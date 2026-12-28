import { parseSample } from "./samples.ts";
import type { Sample } from "./samples.ts";
type Feed = (s: Sample | null, drops?: number) => void;
type SerialPort = {
  open: (options: { baudRate: number; bufferSize: number }) => Promise<void>;
  close: () => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
};
type SerialHost = { requestPort: () => Promise<SerialPort> };
export const serialHost = (navigator as Navigator & { serial?: SerialHost })
  .serial;
export type Stop = () => Promise<void>;
export async function openSerial(
  baud: number,
  mode: "imu" | "bus",
  feed: Feed,
  lost: (s: string) => void,
): Promise<Stop> {
  if (!serialHost) throw Error("Web Serial");
  const port = await serialHost.requestPort();
  await port.open({ baudRate: baud, bufferSize: 65536 });
  if (!port.readable) {
    await port.close();
    throw Error("Port unreadable");
  }
  const reader = port.readable.getReader(),
    decoder = new TextDecoder();
  let active = true,
    partial = "",
    discard = false;
  const task = (async () => {
    try {
      while (active) {
        const { value, done } = await reader.read();
        if (done) break;
        if (mode === "bus") {
          for (let i = 0; i < value.length; i += 128)
            feed({
              id: "bus",
              ts: Date.now(),
              hex: Array.from(value.subarray(i, i + 128), (n) =>
                n.toString(16).toUpperCase().padStart(2, "0"),
              ).join(" "),
            });
          continue;
        }
        const lines = (partial + decoder.decode(value, { stream: true })).split(
          "\n",
        );
        partial = lines.pop()!;
        for (const line of lines) {
          if (discard) {
            discard = false;
            continue;
          }
          if (!line.trim()) continue;
          if (line.length > 4096) {
            feed(null);
            continue;
          }
          try {
            const data = JSON.parse(line);
            feed(parseSample({ ...data, ts: Date.now() }));
          } catch {
            feed(null);
          }
        }
        if (partial.length > 4096) {
          if (!discard) feed(null);
          partial = "";
          discard = true;
        }
      }
    } catch {
      /* missing device or cancelled read */
    } finally {
      reader.releaseLock();
      await port.close().catch(() => {});
      if (active) lost("Serial");
    }
  })();
  return async () => {
    active = false;
    await reader.cancel().catch(() => {});
    await task;
  };
}
type CaptureReply = {
  rows: { ts: number; line: string }[];
  token: string;
  drops: number;
};
export async function openUDP(
  feed: Feed,
  lost: (s: string) => void,
): Promise<Stop> {
  let active = true,
    token = "",
    timer = 0;
  async function call(action: string) {
    const r = await fetch("/api/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Vekiro": "capture" },
      body: JSON.stringify({ action, token }),
      keepalive: action === "close",
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok || !r.headers.get("content-type")?.includes("application/json"))
      throw Error("UDP " + r.status);
    return (await r.json()) as CaptureReply;
  }
  const first = await call("open");
  token = first.token;
  function apply(data: CaptureReply) {
    if (data.drops) feed(null, data.drops);
    for (const row of data.rows) {
      try {
        const raw = JSON.parse(row.line);
        const ts =
          Number.isFinite(raw?.ts) && Math.abs(raw.ts - row.ts) < 5000
            ? raw.ts
            : row.ts;
        feed(parseSample({ ...raw, ts }));
      } catch {
        feed(null);
      }
    }
  }
  apply(first);
  let current: Promise<void> | undefined;
  const poll = async () => {
    try {
      const data = await call("read");
      apply(data);
      if (active)
        timer = window.setTimeout(() => {
          current = poll();
        }, 70);
    } catch {
      if (active) {
        active = false;
        lost("UDP");
        void call("close").catch(() => {});
      }
    }
  };
  current = poll();
  return async () => {
    active = false;
    clearTimeout(timer);
    await current;
    try {
      apply(await call("close"));
    } catch {
      lost("UDP");
    }
  };
}

export function modbus(input: string) {
  const value = input.trim().replaceAll(/\s+/g, "");
  if (!/^(?:[0-9a-f]{2}){1,254}$/i.test(value)) return "";
  const bytes = value.match(/../g)!.map((s) => parseInt(s, 16));
  let crc = 65535;
  for (const b of bytes) {
    crc ^= b;
    for (let n = 0; n < 8; n++)
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return [...bytes, crc & 255, crc >>> 8]
    .map((x) => x.toString(16).toUpperCase().padStart(2, "0"))
    .join(" ");
}
export function decodeField(
  text: string,
  offset: number,
  type: string,
  little: boolean,
  scale: number,
  bias: number,
) {
  const data = text.match(/[0-9a-f]{2}/gi)?.map((x) => parseInt(x, 16));
  if (
    !data ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isFinite(scale) ||
    !Number.isFinite(bias)
  )
    return undefined;
  const view = new DataView(Uint8Array.from(data).buffer);
  try {
    const val =
      type === "i16"
        ? view.getInt16(offset, little)
        : type === "u16"
          ? view.getUint16(offset, little)
          : type === "f32"
            ? view.getFloat32(offset, little)
            : type === "i32"
              ? view.getInt32(offset, little)
              : view.getUint8(offset);
    const result = val * scale + bias;
    return Number.isFinite(result) ? result : undefined;
  } catch {
    return undefined;
  }
}
