import { useEffect, useRef, useState } from "react";
import {
  BoxGeometry,
  CylinderGeometry,
  DirectionalLight,
  GridHelper,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  Color,
  Vector3,
  SRGBColorSpace,
  Box3,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { atTime, knee } from "./samples.ts";
import type { Study, Setup, Side } from "./samples.ts";

type Props = {
  study: Study;
  ts: number;
  setup: Setup;
  light: boolean;
  lengths: number[];
  en: boolean;
};
function makeTwin(canvas: HTMLCanvasElement, dims: number[], light: boolean) {
  const scene = new Scene(),
    camera = new PerspectiveCamera(34, 1, 0.02, 15);
  camera.up.set(0, 0, 1);
  const renderer = new WebGLRenderer({
    canvas,
    alpha: false,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.7));
  const [a, b, w] = dims.map((v) => v / 1000);
  scene.background = new Color(light ? 0xf1f0ec : 0x181a1d);
  const sun = new DirectionalLight(0xfff6e8, 2.2);
  sun.position.set(3, -2, 5);
  const edge = new DirectionalLight(0xa1caff, 1.6);
  edge.position.set(-2, 3, 1);
  scene.add(new HemisphereLight(0xffffff, 0x998777, 1.95), sun, edge);
  const grid = new GridHelper(
    4,
    40,
    light ? 0xb09783 : 0x885442,
    light ? 0xa8aaa6 : 0x686361,
  );
  grid.rotation.x = Math.PI / 2;
  grid.material.transparent = true;
  grid.material.opacity = 0.3;
  scene.add(grid);
  const bones = new Group();
  scene.add(bones);
  bones.position.z = a + b + 0.065;
  const mats = (color: number, metal = 0.3) =>
    new MeshStandardMaterial({ color, metalness: metal, roughness: 0.55 });
  const frame = mats(light ? 0x495667 : 0xc9d0d5),
    shoe = mats(0x3a444f),
    joint = mats(0xff6933),
    sensor = mats(0x35d5ba),
    missing = mats(light ? 0xba3d18 : 0xff8354);
  const box = (parent: Group, size: number[], pos: number[], mat = frame) => {
    const obj = new Mesh(new BoxGeometry(size[0], size[1], size[2]), mat);
    obj.position.fromArray(pos);
    parent.add(obj);
    return obj;
  };
  const pivot = (parent: Group, r: number) => {
    const outer = new Mesh(new CylinderGeometry(r, r, 0.077, 32), shoe);
    const inner = new Mesh(
      new CylinderGeometry(r * 0.72, r * 0.72, 0.081, 32),
      joint,
    );
    const core = new Mesh(
      new CylinderGeometry(r * 0.28, r * 0.28, 0.085, 24),
      frame,
    );
    parent.add(outer, inner, core);
  };
  const sensors = new Map<string, Mesh>();
  function imu(parent: Group, id: string, x: number, z: number) {
    const m = box(parent, [0.022, 0.052, 0.048], [x, 0, z], sensor);
    sensors.set(id, m);
    box(parent, [0.025, 0.029, 0.019], [x, 0, z], shoe);
  }
  const trunk = new Group();
  bones.add(trunk);
  box(trunk, [0.067, w, 0.066], [0, 0, 0], shoe);
  box(trunk, [0.052, 0.093, 0.138], [0, 0, 0.084]);
  imu(trunk, "back", -0.04, 0.11);
  function leg(side: Side) {
    const top = new Group(),
      lower = new Group(),
      foot = new Group();
    top.position.y = ((side === "left" ? 1 : -1) * w) / 2;
    lower.position.z = -a;
    foot.position.z = -b;
    bones.add(top);
    top.add(lower);
    lower.add(foot);
    pivot(top, 0.055);
    pivot(lower, 0.05);
    pivot(foot, 0.029);
    box(top, [0.056, 0.049, a - 0.025], [0, 0, -a / 2]);
    box(top, [0.061, 0.053, 0.066], [0, 0, -a * 0.7], shoe);
    box(lower, [0.046, 0.041, b - 0.02], [0, 0, -b / 2]);
    box(lower, [0.052, 0.044, 0.048], [0, 0, -b * 0.67], shoe);
    box(foot, [0.191, 0.083, 0.028], [0.049, 0, -0.047], shoe);
    box(foot, [0.067, 0.058, 0.04], [0, 0, -0.026], frame);
    imu(top, side + "_thigh", 0.039, -a * 0.42);
    imu(lower, side + "_shin", 0.034, -b * 0.42);
    return { top, lower, foot, side };
  }
  const legs = [leg("left"), leg("right")];
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.minDistance = 0.25;
  controls.maxDistance = 7;
  let frameId = 0,
    disposed = false;
  function render() {
    if (!frameId && !disposed)
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        if (!disposed) renderer.render(scene, camera);
      });
  }
  controls.addEventListener("change", render);
  let previousRatio = 0;
  function reset() {
    const center = new Vector3(0, 0, (a + b + 0.2) * 0.5);
    const range =
      Math.max(a + b + 0.34, w + 0.42) * Math.max(1, 1 / camera.aspect);
    camera.position.set(1.33, 1.52, 0.43).multiplyScalar(range).add(center);
    controls.target.copy(center);
    controls.update();
    render();
  }
  function resize() {
    const width = canvas.clientWidth,
      height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!previousRatio || Math.abs(previousRatio - camera.aspect) > 0.4)
      reset();
    previousRatio = camera.aspect;
    render();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  function update(study: Study, ts: number, setup: Setup) {
    const rad = Math.PI / 180;
    const at = (id: string) => atTime(study, id, ts, setup.gapMs)?.tilt;
    trunk.rotation.y = (at("back") ?? 0) * rad;
    for (const { top, lower, foot, side } of legs) {
      const t = at(side + "_thigh"),
        q = knee(study, side, ts, setup);
      top.rotation.y = (t ?? 0) * rad;
      lower.rotation.y = q == null ? 0 : -q * setup.sign * rad;
      foot.rotation.y = -top.rotation.y - lower.rotation.y;
      top.visible = t != null;
      lower.visible = q != null;
    }
    for (const [id, m] of sensors)
      m.material = at(id) == null ? missing : sensor;
    render();
  }
  return {
    reset,
    update,
    dispose() {
      disposed = true;
      observer.disconnect();
      cancelAnimationFrame(frameId);
      controls.dispose();
      grid.dispose();
      bones.traverse((obj) => {
        if (obj instanceof Mesh) obj.geometry.dispose();
      });
      for (const m of [frame, shoe, sensor, missing, joint]) m.dispose();
      renderer.dispose();
    },
  };
}

export function Twin({ study, ts, setup, light, lengths, en }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null),
    view = useRef<ReturnType<typeof makeTwin> | null>(null);
  const [failed, setFailed] = useState(false);
  const [a, b, w] = lengths;
  useEffect(() => {
    if (!canvas.current) return;
    try {
      view.current = makeTwin(canvas.current, [a, b, w], light);
    } catch {
      setFailed(true);
    }
    return () => {
      view.current?.dispose();
      view.current = null;
    };
  }, [light, a, b, w]);
  useEffect(
    () => view.current?.update(study, ts, setup),
    [study, ts, setup, light, a, b, w],
  );
  return (
    <div className="vk3-twin">
      <canvas
        ref={canvas}
        aria-label={en ? "Sagittal angle preview" : "矢状面角度预览"}
      />
      <div className="vk3-twin-info">
        <span>
          {en ? "Lower limbs" : "下肢连杆"}　/　{a} · {b} · {w} mm
        </span>
        <button onClick={() => view.current?.reset()}>
          {en ? "Reset view" : "复位视角"}
        </button>
      </div>
      <div className="vk3-bottom">
        {failed
          ? "WebGL 2 unavailable"
          : en
            ? "Tilt estimate · hidden segments have no current samples"
            : "倾角估计 · 缺测肢段隐藏，非控制反馈"}
      </div>
    </div>
  );
}

export function Media({
  study,
  ts,
  en,
  showGps,
}: {
  study: Study;
  ts: number;
  en: boolean;
  showGps: boolean;
}) {
  const jpeg = atTime(study, "camera", ts, 350)?.jpeg;
  const [url, setUrl] = useState("");
  useEffect(() => {
    const src = jpeg
      ? URL.createObjectURL(
          new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }),
        )
      : "";
    setUrl(src);
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [jpeg]);
  const fix = atTime(study, "gps", ts, 1500),
    laser = atTime(study, "scan", ts, 500);
  const points = laser?.scan
    ?.flatMap((d, i) => {
      if (!d || d > 10) return [];
      const theta = laser.angle_min! + i * laser.step!;
      return [
        "M" +
          (105 - Math.sin(theta) * d * 10).toFixed(2) +
          " " +
          (105 - Math.cos(theta) * d * 10).toFixed(2) +
          "h1",
      ];
    })
    .join("");
  return (
    <div className="vk3-media">
      {study.tracks.has("camera") &&
        (jpeg && url ? (
          <img src={url} alt="JPEG" />
        ) : (
          <span>{en ? "Camera gap" : "视频缺测"}</span>
        ))}
      {study.tracks.has("scan") && (
        <div>
          {points ? (
            <svg viewBox="0 0 210 210" aria-label="LaserScan · 10 m">
              {[2, 5, 10].map((x) => (
                <circle
                  key={x}
                  cx={105}
                  cy={105}
                  r={x * 10}
                  fill="none"
                  stroke="var(--line)"
                />
              ))}
              <path d="M105 101l-3 7 3-1 3 1z" fill="var(--signal)" />
              <path d={points} stroke="var(--vk-teal)" strokeWidth="2" />
            </svg>
          ) : (
            "—"
          )}
          LaserScan · 10 m
        </div>
      )}
      {study.tracks.has("gps") && (
        <small>
          GPS　
          {!fix
            ? "—"
            : showGps
              ? fix.lat!.toFixed(6) + ", " + fix.lon!.toFixed(6)
              : en
                ? "Fix hidden"
                : "位置已隐藏"}
        </small>
      )}
    </div>
  );
}
