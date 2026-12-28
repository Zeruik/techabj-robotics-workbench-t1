import { channels, systems, checkTopics } from "./ros-kit.js";

// Only portable settings belong here. No serial paths, tokens or recordings.
export const defaults = Object.freeze({
  side: "left",
  hz: 100,
  baud: 460800,
  format: "timed",
  gapMs: 100,
  gravity: 9.80665,
  axis: "y",
  sign: 1,
  leftZero: 0,
  rightZero: 0,
});
const choices = {
  side: ["left", "right", "udp"],
  hz: [10, 25, 50, 100, 200, 400],
  baud: [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600],
  format: ["short", "sample", "timed"],
  axis: ["x", "y", "z"],
  sign: [1, -1],
};
export function setupValues(raw) {
  const out = { ...defaults };
  for (const [k, values] of Object.entries(choices))
    if (values.includes(raw?.[k])) out[k] = raw[k];
  for (const key of ["leftZero", "rightZero"])
    if (Number.isFinite(raw?.[key]) && Math.abs(raw[key]) <= 180)
      out[key] = raw[key];
  if (Number.isInteger(raw?.gapMs) && raw.gapMs >= 10 && raw.gapMs <= 2000)
    out.gapMs = raw.gapMs;
  return out;
}

// Reconcile by frame + message type, never by row index.
export function portableProject(model, raw) {
  const rows = new Map();
  if (Array.isArray(raw?.streams))
    for (const s of raw.streams.slice(0, 4096)) {
      if (
        typeof s?.topic !== "string" ||
        typeof s.frame !== "string" ||
        typeof s.type !== "string" ||
        typeof s.enabled !== "boolean"
      )
        continue;
      try {
        checkTopics([s]);
      } catch {
        continue;
      }
      rows.set(s.frame + "|" + s.type, s);
    }
  const streams = channels(model).map((row) => {
    const saved = rows.get(row.frame + "|" + row.type);
    return {
      ...row,
      topic: saved?.topic ?? row.topic,
      enabled: saved?.enabled ?? true,
    };
  });
  return {
    schema: 1,
    target:
      typeof raw?.target === "string" && Object.hasOwn(systems, raw.target)
        ? raw.target
        : "humble",
    packageName:
      typeof raw?.packageName === "string" &&
      /^[a-z][a-z0-9_]{0,62}$/.test(raw.packageName)
        ? raw.packageName
        : "",
    streams,
    setup: setupValues(raw?.setup),
  };
}
export function exportKit(model, stored) {
  const { target, streams } = portableProject(model, stored);
  return {
    target,
    topics: checkTopics(
      streams
        .filter((s) => s.enabled)
        .map(({ topic, frame, type }) => ({ topic, frame, type })),
    ),
  };
}
