import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  HemisphereLight,
  DirectionalLight,
  GridHelper,
  Color,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import URDFLoader from "urdf-loader";
import { disposeRobot } from "./core/assets.js";
import { cheetah } from "./core/draft.js";
import "./draft.css";
import { renderScale } from "./core/render-scale.js";

export function openDraft(apply, tr) {
  const dialog = document.createElement("dialog");
  dialog.className = "draft-studio";
  dialog.setAttribute("aria-label", "Draft Cheetah");
  dialog.innerHTML = `
 <header><strong>Draft · Cheetah</strong><small>MIT U12 × 12</small><button class="button button-small" data-close>${tr("关闭", "Close")} ×</button></header>
 <section><div class="draft-viewport"><div>${tr("拖动旋转 · 滚轮缩放", "Drag to rotate · Scroll to zoom")}</div></div>
 <div class="draft-controls">
 <label>${tr("大腿", "Thigh")} <output></output><input type="range" min="200" max="320" step="10" value="250"></label>
 <label>${tr("小腿", "Shank")} <output></output><input type="range" min="180" max="300" step="10" value="230"></label>
 <select class="number-field" aria-label="${tr("站姿", "Stance")}"><option>${tr("固定关节角", "Fixed joint angles")}</option><option>${tr("足端对齐髋部（侧视）", "Feet under hips (side view)")}</option></select>
 <dl aria-live="polite"></dl>
 <small>72 N·m · 40 rad/s · 6∶1 · 1.1 kg / ${tr("台", "motor")}</small>
 <p></p><small>${tr("四足静立，无额外负载。力矩取同类关节最大绝对值。机身为简化盒体，未验证动态与热性能。", "Static stance, no payload. Maximum absolute torque per joint group. Simplified trunk. Dynamics and thermal limits unverified.")}</small>
 <footer><button class="button" data-reset>${tr("重置", "Reset")}</button><button class="button button-primary" data-apply>${tr("载入工作台", "Load model")} ↗</button></footer>
 </div></section>`;
  document.body.append(dialog);
  dialog.showModal();
  const $ = (s) => dialog.querySelector(s),
    view = $(".draft-viewport"),
    [u, l] = dialog.querySelectorAll("input"),
    outputs = dialog.querySelectorAll("output"),
    mode = $("select");
  const scene = new Scene(),
    camera = new PerspectiveCamera(36, 1, 0.01, 30),
    renderer = new WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  view.append(renderer.domElement);
  scene.background = new Color(
    document.body.classList.contains("light-mode") ? 0xf1efe9 : 0x1c1d1f,
  );
  camera.up.set(0, 0, 1);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enablePan = false;
  orbit.minDistance = 0.65;
  orbit.maxDistance = 6;
  const sun = new DirectionalLight(0xffffff, 2.1);
  sun.position.set(2, -3, 5);
  const grid = new GridHelper(4, 40, 0x9a6041, 0x484849);
  grid.rotation.x = Math.PI / 2;
  grid.material.transparent = true; grid.material.opacity = 0.5; scene.add(grid, sun, new HemisphereLight(0xffffff, 0xb8cbe4, 2));
  let model, result, frame, paint;
  const resolution = renderScale(renderer, draw, view, tr);
  function draw() {
    if (paint) return;
    paint = requestAnimationFrame((now) => {
      paint = null;
      resolution.beforeFrame(now);
      renderer.render(scene, camera);
    });
  }
  function fit() {
    const w = view.clientWidth,
      h = view.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    renderer.setSize(w, h, false);
    camera.updateProjectionMatrix();
    orbit.target.set(0, 0, 0.26);
    camera.position
      .set(0.95, -1.54, 1.03)
      .sub(orbit.target)
      .multiplyScalar(Math.max(1, 1.16 / camera.aspect))
      .add(orbit.target);
    orbit.update();
    draw();
  }
  function update() {
    cancelAnimationFrame(frame);
    const i = mode.selectedIndex;
    result = cheetah(+u.value, +l.value, i);
    const { row, angles, xml } = result;
    if (!model) {
      model = new URDFLoader().parse(xml);
      scene.add(model);
    } else {
      // Only link lengths change. Keep geometry and GPU buffers alive.
      const thigh = +u.value / 1000,
        shank = +l.value / 1000;
      for (const leg of ["fl", "fr", "rl", "rr"]) {
        const visuals = (part) =>
          model.links[leg + "_" + part + "_leg_link"].children.filter(
            (c) => c.isURDFVisual,
          );
        const [upper, pivot] = visuals("upper"),
          [lower, foot] = visuals("lower");
        upper.position.z = row.upper[3];
        upper.children[0].scale.y = thigh - 0.09269;
        pivot.position.z = model.joints[leg + "_knee"].position.z = -thigh;
        lower.position.z = -shank / 2;
        lower.children[0].scale.y = shank;
        foot.position.z = -shank;
      }
    }
    for (const [name, a] of Object.entries(angles))
      model.joints[name].setJointValue(...a);
    model.position.z = row.height / 1000;
    outputs[0].value = u.value + " mm";
    outputs[1].value = l.value + " mm";
    const [, , k, p, r, dx] = row.poses[i];
    $("dl").innerHTML = [
      [tr("整机质量", "Total mass"), row.mass.toFixed(2) + " kg"],
      [tr("机身中心高度", "Body height"), row.height.toFixed(1) + " mm"],
      [tr("足端前移", "Foot offset"), dx.toFixed(1) + " mm"],
      [tr("膝关节", "Knee"), k.toFixed(2) + " N·m"],
      [tr("髋俯仰", "Hip pitch"), p.toFixed(2) + " N·m"],
      [tr("髋外展", "Hip roll"), r.toFixed(2) + " N·m"],
    ]
      .map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`)
      .join("");
    $("p").textContent = row.flags.length
      ? row.flags.includes("outside_2sigma")
        ? tr("整机质量超出同腿长参考区间", "Mass outside reference band")
        : tr("躯干质量占比偏低", "Low trunk mass fraction")
      : tr("三项质量指标在参考区间内", "Mass checks within reference bands");
    $("p").style.color = row.flags.length ? "var(--orange)" : "var(--green)";
    draw();
  }
  const observer = new ResizeObserver(fit);
  observer.observe(view);
  orbit.addEventListener("change", draw);
  orbit.addEventListener("change", resolution.motion);
  dialog.oninput = (event) => {
    if (event.target === u || event.target === l) resolution.motion();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(update);
  };
  $("[data-close]").onclick = () => dialog.close();
  $("[data-reset]").onclick = () => {
    u.value = 250;
    l.value = 230;
    mode.selectedIndex = 0;
    update();
    fit();
  };
  $("[data-apply]").onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      update();
      if (await apply(result)) dialog.close();
      else
        $("p").textContent = tr(
          "未载入，当前模型已保留",
          "Not loaded. Current model retained.",
        );
    } finally {
      btn.disabled = false;
    }
  };
  dialog.onclose = () => {
    resolution.dispose();
    cancelAnimationFrame(paint);
    cancelAnimationFrame(frame);
    observer.disconnect();
    orbit.dispose();
    disposeRobot(scene);
    renderer.dispose();
    renderer.forceContextLoss();
    dialog.remove();
  };
  update();
  fit();
}
