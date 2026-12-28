import { binary } from "./kernel-binary.ts";
const fallback = {
  complementary(
    prev: number,
    rate: number,
    delta: number,
    tilt: number,
    trust: number,
  ) {
    const predict = prev + (rate * delta * 180) / Math.PI;
    const error = tilt - predict;
    const result =
      predict +
      ((trust * delta) / (0.35 + delta)) *
        (error > 180 ? error - 360 : error < -180 ? error + 360 : error);
    return result > 180 ? result - 360 : result < -180 ? result + 360 : result;
  },
  gravity_moment: (mass: number, lever: number, support: number) =>
    mass * 9.80665 * lever * support,
  energy_wh: (v: number, i: number, v2: number, i2: number, ms: number) =>
    ((v * i + v2 * i2) * ms) / 7200000,
};
function load() {
  try {
    const mod = new WebAssembly.Module(
      Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)),
    );
    return new WebAssembly.Instance(mod).exports as unknown as typeof fallback;
  } catch {
    return fallback;
  }
}
export const kernel = load();
export const engine = kernel === fallback ? "JS" : "Rust · WASM";
