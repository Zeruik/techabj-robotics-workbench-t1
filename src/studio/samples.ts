import { kernel } from "./kernel.ts";
export const ids = [
  "back",
  "left_thigh",
  "left_shin",
  "right_thigh",
  "right_shin",
] as const;
export type ImuID = (typeof ids)[number];
export type Side = "left" | "right";
export type Vec = [number, number, number];
export type Setup = {
  side: Side | "udp";
  hz: number;
  baud: number;
  format: "short" | "sample" | "timed";
  gapMs: number;
  axis: "x" | "y" | "z";
  sign: number;
  leftZero: number;
  rightZero: number;
  gravity: number;
};
export type Sample = {
  id: string;
  ts: number;
  seq?: number;
  t_us?: number;
  accel?: Vec;
  gyro?: Vec;
  mag?: Vec;
  angle_rad?: number;
  absolute_rad?: number;
  current_a?: number;
  voltage_v?: number;
  torque_nm?: number;
  label?: string;
  jpeg?: Uint8Array;
  lat?: number;
  lon?: number;
  alt?: number;
  scan?: number[];
  angle_min?: number;
  step?: number;
  bytes?: number;
  hex?: string;
};
export const maxRows = 300000;
export const valid = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e9;
const vector = (x: unknown): x is Vec =>
  Array.isArray(x) && x.length === 3 && x.every(valid);
const devices = new Set<string>([
  ...ids,
  "left_knee",
  "right_knee",
  "terrain",
  "gps",
  "scan",
  "camera",
  "bus",
]);
const fields = [
  "angle_rad",
  "absolute_rad",
  "current_a",
  "voltage_v",
  "torque_nm",
] as const;
export function parseSample(value: unknown, fallback?: number): Sample | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<Sample>;
  const ts = v.ts === undefined ? fallback : v.ts;
  if (
    !v.id ||
    !devices.has(v.id) ||
    typeof ts !== "number" ||
    !Number.isFinite(ts) ||
    ts < 0 ||
    ts > Number.MAX_SAFE_INTEGER / 1000
  )
    return null;
  const s: Sample = { id: v.id, ts };
  for (const key of ["seq", "t_us"] as const) {
    const n = v[key];
    if (n !== undefined) {
      if (
        !Number.isSafeInteger(n) ||
        n < 0 ||
        (key === "seq" && n > 4294967295)
      )
        return null;
      s[key] = n;
    }
  }
  if (ids.some((id) => id === s.id)) {
    if (!vector(v.gyro) || !vector(v.accel)) return null;
    s.accel = v.accel;
    s.gyro = v.gyro;
    if (v.mag !== undefined) {
      if (!vector(v.mag)) return null;
      s.mag = v.mag;
    }
  } else if (s.id.endsWith("_knee")) {
    if (!fields.some((k) => valid(v[k]))) return null;
    for (const key of fields)
      if (v[key] !== undefined) {
        if (!valid(v[key])) return null;
        s[key] = v[key];
      }
  } else if (s.id === "terrain") {
    if (typeof v.label !== "string" || !v.label.trim() || v.label.length > 100)
      return null;
    s.label = v.label;
  } else if (s.id === "gps") {
    if (
      !valid(v.lat) ||
      !valid(v.lon) ||
      Math.abs(v.lat) > 90 ||
      Math.abs(v.lon) > 180
    )
      return null;
    s.lat = v.lat;
    s.lon = v.lon;
    if (valid(v.alt)) s.alt = v.alt;
  } else if (s.id === "scan") {
    if (
      !Array.isArray(v.scan) ||
      v.scan.length > 8192 ||
      !v.scan.length ||
      !valid(v.angle_min) ||
      !valid(v.step) ||
      !v.step
    )
      return null;
    s.scan = v.scan.map((x) => (valid(x) && x > 0 ? x : 0));
    s.step = v.step;
    s.angle_min = v.angle_min;
  } else if (s.id === "camera") {
    if (
      !(v.jpeg instanceof Uint8Array) ||
      v.jpeg.length > 2_000_000 ||
      v.jpeg[0] !== 255 ||
      v.jpeg[1] !== 216
    )
      return null;
    s.jpeg = v.jpeg;
  } else if (s.id === "bus") {
    if (
      typeof v.hex !== "string" ||
      !/^([0-9a-fA-F]{2} ){0,127}[0-9a-fA-F]{2}$/.test(v.hex)
    )
      return null;
    s.hex = v.hex.toUpperCase();
  } else return null;
  return s;
}

export function demo(): Sample[] {
  const rows: Sample[] = [];
  for (let i = 0; i < 1200; i++) {
    const ts = i * 10;
    for (const [j, id] of ids.entries()) {
      if (id === "left_shin" && i >= 460 && i < 512) continue;
      const phase = i * 0.053 + (j >= 3 ? Math.PI : 0);
      const thigh = 0.22 * Math.sin(phase);
      const knee = 0.5 * (1 - Math.cos(phase));
      const tilt =
        j === 0 ? 0.08 * Math.sin(phase) : thigh - (j % 2 === 0 ? knee : 0);
      const rate =
        j === 0
          ? 0.424 * Math.cos(phase)
          : 5.3 *
            (0.22 * Math.cos(phase) -
              (j % 2 === 0 ? 0.5 * Math.sin(phase) : 0));
      rows.push({
        ts,
        id,
        seq: i,
        t_us: ts * 1000,
        accel: [-9.80665 * Math.sin(tilt), 0, 9.80665 * Math.cos(tilt)],
        gyro: [0, rate, 0],
        ...(j === 0 ? { mag: [0.000021, 0, 0] as Vec } : {}),
      });
    }
    if (i % 2 === 0)
      for (const dir of ["left", "right"]) {
        const phase = i * 0.053 + (dir === "left" ? 0 : Math.PI),
          knee = 0.5 * (1 - Math.cos(phase));
        const pulse =
          dir === "left" ? 3.8 * Math.exp(-(((i - 489) / 16) ** 2)) : 0;
        const current = 1.8 + 1.25 * Math.sin(phase + 0.7) + pulse;
        rows.push({
          id: dir + "_knee",
          ts,
          seq: i / 2,
          angle_rad: knee + 0.012,
          absolute_rad: knee + 1.2,
          current_a: current,
          voltage_v: 24 - 0.06 * current,
          torque_nm: current * 0.85,
        });
      }
    if (i % 10 === 0)
      rows.push({
        id: "terrain",
        ts,
        label: i > 420 && i < 840 ? "stairs" : "level",
      });
  }
  return rows;
}

export function budget(setup: Setup) {
  return (["left", "right"] as const).map((side) => {
    const keys = ids.filter(
      (id) => id.startsWith(side) || (id === "back" && setup.side === side),
    );
    let bytes = 0;
    for (const id of keys) {
      const short = setup.format === "short";
      const frame = {
        id,
        gyro: short
          ? [id === "back" ? 0 : 0.1, 0, 0]
          : [-0.1234, 1.2345, -0.0123],
        accel: short ? [0, 0, 9.81] : [-0.1234, 0.0234, 9.8123],
        ...(id === "back"
          ? { mag: short ? [0.000021, 0, 0] : [-0.000021, 0.000033, 0.000006] }
          : {}),
        ...(setup.format === "timed" ? { seq: 12345, t_us: 123456789 } : {}),
      };
      bytes += JSON.stringify(frame).length + 1;
    }
    const bits = bytes * 10 * setup.hz;
    return {
      side,
      keys,
      bytes,
      bits,
      load: bits / setup.baud,
      limit: Math.floor(setup.baud / 10 / bytes),
    };
  });
}

export type Point = Sample & { tilt?: number };
export type Track = {
  rows: Point[];
  missing: number;
  resets: number;
  duplicates: number;
  hz: number;
  maxGap: number;
  hasCounter: boolean;
  gaps: [number, number][];
  energy: number;
  covered: number;
};
function newTrack(): Track {
  return {
    rows: [],
    missing: 0,
    resets: 0,
    duplicates: 0,
    hz: 0,
    maxGap: 0,
    hasCounter: false,
    gaps: [],
    energy: 0,
    covered: 0,
  };
}
export function analyze(rows: Sample[], setup: Setup) {
  const tracks = new Map<string, Track>();
  for (const row of rows) {
    if (!tracks.has(row.id)) tracks.set(row.id, newTrack());
    const track = tracks.get(row.id)!;
    const previous = track.rows.at(-1);
    const reset =
      previous?.t_us != null && row.t_us != null && previous.t_us > row.t_us;
    if (row.seq != null) track.hasCounter = true;
    if (previous?.seq != null && row.seq != null && !reset) {
      const delta = (row.seq - previous.seq) >>> 0;
      if (!delta) track.duplicates++;
      else if (delta >= 0x80000000) track.resets++;
      else track.missing += delta - 1;
    }
    if (reset || (previous && previous.ts > row.ts)) track.resets++;
    track.rows.push({ ...row });
  }
  let first = Infinity,
    last = -Infinity;
  for (const track of tracks.values()) {
    const a = track.rows.sort((x, y) => x.ts - y.ts);
    first = Math.min(first, a[0].ts);
    last = Math.max(last, a.at(-1)!.ts);
    const span = a.at(-1)!.ts - a[0].ts;
    track.hz = span > 0 ? ((a.length - 1) * 1000) / span : 0;
    for (let j = 0; j < a.length; j++) {
      const s = a[j],
        p = a[j - 1],
        dt = p ? s.ts - p.ts : 0;
      track.maxGap = Math.max(dt, track.maxGap);
      if (dt > setup.gapMs) track.gaps.push([p.ts + setup.gapMs, s.ts]);
      if (
        dt > 0 &&
        dt <= setup.gapMs &&
        valid(s.current_a) &&
        valid(s.voltage_v) &&
        valid(p.current_a) &&
        valid(p.voltage_v)
      ) {
        track.energy += kernel.energy_wh(
          p.voltage_v,
          p.current_a,
          s.voltage_v,
          s.current_a,
          dt,
        );
        track.covered += dt;
      }
      if (!s.accel || !s.gyro) continue;
      const [x, y, z] = s.accel;
      const m = Math.hypot(x, y, z);
      const axis = setup.axis === "x" ? 0 : setup.axis === "y" ? 1 : 2;
      const uv = axis === 0 ? [y, z] : axis === 1 ? [-x, z] : [x, y];
      if (Math.hypot(...uv) < 1e-5 || Math.abs(s.gyro[axis]) > 100) continue;
      const tilt = (Math.atan2(uv[0], uv[1]) * 180) / Math.PI;
      const trust = Math.max(0, 1 - Math.abs(m / setup.gravity - 1) * 3);
      const deviceDt =
        s.t_us != null && p?.t_us != null ? (s.t_us - p.t_us) / 1000 : dt;
      if (
        !p ||
        p.tilt == null ||
        dt > setup.gapMs ||
        deviceDt < 0 ||
        deviceDt > setup.gapMs
      ) {
        if (trust > 0.2) s.tilt = tilt;
      } else
        s.tilt = kernel.complementary(
          p.tilt,
          s.gyro[axis],
          deviceDt / 1000,
          tilt,
          trust,
        );
    }
  }
  return {
    tracks,
    first: rows.length ? first : 0,
    last: rows.length ? last : 0,
    span: rows.length ? last - first : 0,
  };
}
export type Study = ReturnType<typeof analyze>;
export function atTime(study: Study, id: string, ts: number, gap: number) {
  const a = study.tracks.get(id)?.rows;
  if (!a) return undefined;
  let lo = 0,
    hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid].ts <= ts) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && ts - a[lo - 1].ts <= gap ? a[lo - 1] : undefined;
}
export function wrap(v: number) {
  return ((((v + 180) % 360) + 360) % 360) - 180;
}
export function knee(study: Study, side: Side, ts: number, setup: Setup) {
  const a = atTime(study, side + "_thigh", ts, setup.gapMs),
    b = atTime(study, side + "_shin", ts, setup.gapMs);
  if (a?.tilt == null || b?.tilt == null || Math.abs(a.ts - b.ts) > setup.gapMs)
    return undefined;
  return wrap(
    wrap(a.tilt - b.tilt) * setup.sign -
      (side === "left" ? setup.leftZero : setup.rightZero),
  );
}
export function metrics(study: Study, setup: Setup, side: Side) {
  const motor = study.tracks.get(side + "_knee");
  let peak = 0,
    peakTs = 0,
    squared = 0,
    n = 0,
    measured = 0;
  for (const s of motor?.rows ?? []) {
    if (s.current_a != null) {
      measured++;
      if (Math.abs(s.current_a) >= peak) {
        peak = Math.abs(s.current_a);
        peakTs = s.ts;
      }
    }
    const v = knee(study, side, s.ts, setup);
    if (v != null && s.angle_rad != null) {
      squared += wrap(v - (s.angle_rad * 180) / Math.PI) ** 2;
      n++;
    }
  }
  return {
    peak: measured ? peak : undefined,
    peakTs,
    rmse: n ? Math.sqrt(squared / n) : undefined,
    count: n,
    energy: motor?.covered ? motor.energy : undefined,
    covered: motor?.covered ?? 0,
  };
}
