import { McapStreamReader, McapWriter } from "@mcap/core";
import { CdrReader } from "@foxglove/cdr";
import { decompress } from "fzstd";
import { parseSample, maxRows, ids, valid } from "./samples.ts";
import type { Sample } from "./samples.ts";

const decoder = new TextDecoder("utf-8", { fatal: true }),
  encoder = new TextEncoder();
const maxSize = 192 * 1024 * 1024;
function bytes64(buf: Uint8Array) {
  let text = "";
  for (let i = 0; i < buf.length; i += 16384)
    text += String.fromCharCode(...buf.subarray(i, i + 16384));
  return btoa(text);
}
export function line(sample: Sample) {
  return JSON.stringify(sample, (key, val) =>
    key === "jpeg" ? bytes64(val) : val,
  );
}
export function parseLine(text: string, ts?: number) {
  if (text.length > 3000000) return null;
  try {
    const obj = JSON.parse(text);
    if (obj?.id === "camera" && typeof obj.jpeg === "string") {
      obj.jpeg = Uint8Array.from(atob(obj.jpeg), (c) => c.charCodeAt(0));
    }
    return parseSample(obj, ts);
  } catch {
    return null;
  }
}

function decodeRos(
  type: string,
  topic: string,
  data: Uint8Array,
  time: number,
  bindings: Record<string, string>,
) {
  const r = new CdrReader(data);
  const key = type.replace("/msg/", "/");
  if (key === "std_msgs/String") {
    const label = r.string();
    if (topic.endsWith("/terrain"))
      return parseSample({ id: "terrain", ts: time, label });
    if (topic.endsWith("/sample")) return parseLine(label, time);
    return null;
  }
  if (
    ![
      "sensor_msgs/Imu",
      "sensor_msgs/CompressedImage",
      "sensor_msgs/NavSatFix",
      "sensor_msgs/LaserScan",
      "sensor_msgs/JointState",
    ].includes(key)
  )
    return null;
  const sec = r.int32(),
    ns = r.uint32(),
    frame = r.string();
  const ts =
    (sec > 0 || ns > 0) && sec >= 0 && ns < 1e9
      ? (sec * 1e6 + Math.floor(ns / 1000)) / 1000
      : time;
  const f = () => r.float64(),
    vec = () => [f(), f(), f()];
  if (key === "sensor_msgs/Imu") {
    const id = Object.hasOwn(bindings, topic)
      ? bindings[topic]
      : frame.startsWith("imu_")
        ? frame.slice(4)
        : frame;
    if (!ids.some((k) => k === id)) return null;
    r.float64Array(13);
    const gyro = vec();
    r.float64Array(9);
    const accel = vec();
    r.float64Array(9);
    return parseSample({ id, ts, gyro, accel });
  }
  if (key === "sensor_msgs/CompressedImage") {
    const format = r.string().toLowerCase();
    if (!/jpe?g/.test(format)) return null;
    const jpeg = r.uint8Array();
    if (jpeg.length > 2e6) return null;
    return parseSample({ id: "camera", ts, jpeg: jpeg.slice() });
  }
  if (key === "sensor_msgs/NavSatFix") {
    if (r.int8() < 0) return null;
    r.uint16();
    return parseSample({ id: "gps", ts, lat: f(), lon: f(), alt: f() });
  }
  if (key === "sensor_msgs/LaserScan") {
    const angle_min = r.float32();
    r.float32();
    const step = r.float32();
    r.float32();
    r.float32();
    const min = r.float32(),
      max = r.float32(),
      n = r.uint32();
    if (n > 8192) return null;
    return parseSample({
      id: "scan",
      ts,
      angle_min,
      step,
      scan: Array.from(r.float32Array(n), (x) =>
        x >= min && x <= max ? x : 0,
      ),
    });
  }
  if (key === "sensor_msgs/JointState" && topic.endsWith("/state")) {
    if (r.uint32() !== 1) return null;
    const id = r.string();
    if (!["left_knee", "right_knee"].includes(id)) return null;
    const angle_rad = r.float64Array()[0];
    r.float64Array();
    const torque_nm = r.float64Array()[0];
    return parseSample({ id, ts, angle_rad, torque_nm });
  }
  return null;
}

export function readRecording(
  bytes: Uint8Array,
  bindings: Record<string, string> = {},
) {
  if (bytes.length > maxSize) throw Error("192 MiB");
  let skipped = 0,
    invalid = 0,
    expanded = 0,
    media = 0;
  let rows: Sample[] = [];
  const timing = new Map<string, { seq?: number; t_us?: number }>();
  const preferred = new Set<string>();
  const add = (row: Sample | null) => {
    if (!row) {
      invalid++;
      return;
    }
    if (rows.length >= maxRows) throw Error("300000 samples");
    media += (row.jpeg?.length ?? 0) + (row.scan?.length ?? 0) * 8;
    if (media > maxSize) throw Error("192 MiB");
    rows.push(row);
  };
  if (bytes[0] === 0x89) {
    const reader = new McapStreamReader({
      decompressHandlers: {
        zstd: (data, size) => {
          if (
            size > 64n * 1024n * 1024n ||
            (expanded += Number(size)) > 512 * 1024 * 1024
          )
            throw Error("MCAP chunk size");
          return decompress(data, new Uint8Array(Number(size)));
        },
      },
    });
    reader.append(bytes);
    const types = new Map<number, string>(),
      channels = new Map<
        number,
        { topic: string; encoding: string; type: string }
      >();
    let rec;
    while ((rec = reader.nextRecord()) != null) {
      if (rec.type === "Schema") types.set(rec.id, rec.name);
      else if (rec.type === "Channel")
        channels.set(rec.id, {
          topic: rec.topic,
          encoding: rec.messageEncoding,
          type: types.get(rec.schemaId) ?? "",
        });
      else if (rec.type === "Message") {
        const chan = channels.get(rec.channelId);
        if (!chan) {
          skipped++;
          continue;
        }
        const time = Number(rec.logTime / 1000n) / 1000;
        if (chan.encoding === "json") {
          let sample: Sample | null = null;
          try {
            sample = parseLine(decoder.decode(rec.data), time);
          } catch {}
          add(sample);
        } else if (chan.encoding === "cdr") {
          let row: Sample | null = null;
          try {
            if (
              chan.topic.endsWith("/timing") &&
              chan.type.replace("/msg/", "/") === "std_msgs/String"
            ) {
              const meta = JSON.parse(new CdrReader(rec.data).string());
              if (
                timing.size < maxRows &&
                ids.includes(meta.id) &&
                typeof meta.host_ns === "string" &&
                /^[0-9]{1,20}$/.test(meta.host_ns)
              ) {
                const key =
                  meta.id +
                  "_" +
                  Math.round(Number(BigInt(meta.host_ns) / 1000n));
                timing.set(key, {
                  seq: meta.seq ?? undefined,
                  t_us: meta.t_us ?? undefined,
                });
              }
              continue;
            }
            row = decodeRos(chan.type, chan.topic, rec.data, time, bindings);
          } catch {
            invalid++;
            continue;
          }
          if (!row) {
            skipped++;
            continue;
          }
          if (chan.topic.endsWith("/sample") && row.id.endsWith("_knee"))
            preferred.add(row.id);
          if (chan.topic.endsWith("/state")) row.bytes = 1;
          add(row);
        } else skipped++;
      }
    }
    if (!reader.done() || reader.bytesRemaining())
      throw Error("Incomplete MCAP");
    if (preferred.size)
      rows = rows.filter((r) => !r.bytes || !preferred.has(r.id));
    for (const row of rows) {
      delete row.bytes;
      const m = timing.get(row.id + "_" + Math.round(row.ts * 1000));
      if (m && parseSample({ ...row, ...m })) Object.assign(row, m);
    }
  } else {
    if (bytes.length > 64 * 1024 * 1024) throw Error("JSONL 64 MiB");
    let start = 0;
    for (let i = 0; i <= bytes.length; i++)
      if (i === bytes.length || bytes[i] === 10) {
        const text = decoder.decode(bytes.subarray(start, i)).trim();
        if (text) add(parseLine(text));
        start = i + 1;
      }
  }
  if (!rows.length) throw Error("No supported samples");
  return { rows, skipped, invalid };
}

export async function writeRecording(samples: Sample[]) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const writer = new McapWriter({
    writable: {
      position: () => BigInt(size),
      async write(b) {
        size += b.length;
        if (size > maxSize) throw Error("192 MiB");
        chunks.push(b.slice());
      },
    },
  });
  await writer.start({ profile: "", library: "Vekiro Studio" });
  const channels = new Map<string, number>();
  const schemaId = await writer.registerSchema({
    name: "vekiro.Sample",
    encoding: "jsonschema",
    data: encoder.encode(
      JSON.stringify({
        type: "object",
        required: ["id", "ts"],
        properties: { id: { type: "string" }, ts: { type: "number" } },
      }),
    ),
  });
  for (const sample of samples) {
    if (!valid(sample.ts / 1e6)) throw Error("Invalid time");
    if (!channels.has(sample.id))
      channels.set(
        sample.id,
        await writer.registerChannel({
          topic: "/vekiro/" + sample.id,
          metadata: new Map(),
          messageEncoding: "json",
          schemaId,
        }),
      );
    const ns = BigInt(Math.round(sample.ts * 1000)) * 1000n;
    await writer.addMessage({
      channelId: channels.get(sample.id)!,
      sequence: sample.seq ?? 0,
      logTime: ns,
      publishTime: ns,
      data: encoder.encode(line(sample)),
    });
  }
  await writer.end();
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
