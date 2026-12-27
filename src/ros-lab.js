import { templates, makeTemplate } from "./core/ros-templates.js";
import { channels, jointRows, checkTopics, systems } from "./core/ros-kit.js";
import "./ros-lab.css";
const by = (id) => document.getElementById(id);
export function openLab(tr, apply) {
  const d = document.createElement("dialog");
  d.className = "info-dialog lab-dialog";
  d.dataset.noTranslate = "";
  d.setAttribute("aria-label", "ROS 2 Lab");
  d.innerHTML = `<div class="dialog-top">TECHABJ / ROS 2 LAB<button class="icon-button" aria-label="Close">×</button></div>
 <h2>${tr("从机器人模板开始", "Start from a robot template")}</h2>
 <div class="lab-options"></div><p></p><div class="lab-dims"></div>
 <div class="lab-note">${tr("尺寸单位为 mm。质量、惯量和关节限位均为演示值。请勿用于穿戴或驱动设备。", "Dimensions in mm. Example mass, inertia and limits. Do not use for wear or actuation.")}</div>
 <div class="lab-error" role="alert"></div>
 <button class="button button-primary" id="lab-load">${tr("生成并载入三维模型", "Build and load model")} ↗</button>`;
  document.body.append(d);
  d.onclose = () => d.remove();
  d.querySelector(".icon-button").onclick = () => d.close();
  const names = {
    exo: [
      tr("下肢外骨骼", "Exoskeleton"),
      tr(
        "双侧髋、膝、踝 · 6 个转动关节 · 骨盆及双小腿 IMU",
        "Six joints and three IMUs on pelvis and shanks",
      ),
    ],
    rover: [
      tr("差速小车", "Differential drive"),
      tr(
        "双驱动轮 · 前后滑块 · 相机、雷达、IMU",
        "Two wheels, skids, camera, lidar and IMU",
      ),
    ],
    rig: [
      tr("多模态支架", "Sensor rig"),
      tr(
        "双目光学坐标系 · 激光雷达 · IMU",
        "Stereo optical frames, lidar and IMU",
      ),
    ],
  };
  let selected;
  const msg = d.querySelector(".lab-error");
  for (const [key, [label, desc]] of Object.entries(names)) {
    const b = document.createElement("button");
    b.className = "button";
    b.textContent = label;
    b.dataset.kind = key;
    b.onclick = () => {
      selected = key;
      msg.textContent = "";
      for (const t of d.querySelectorAll("[data-kind]"))
        t.setAttribute("aria-pressed", String(t === b));
      d.querySelector("p").textContent = desc;
      d.querySelector(".lab-dims").innerHTML = templates[key]
        .map(
          ([zh, en, v, lo, hi]) =>
            `<label>${tr(zh, en)}<input class="number-field" type="number" min="${lo}" max="${hi}" value="${v}" required><small>${lo}–${hi} mm</small></label>`,
        )
        .join("");
    };
    d.querySelector(".lab-options").append(b);
  }
  d.querySelector('[data-kind="exo"]').click();
  by("lab-load").onclick = async () => {
    const inputs = Array.from(d.querySelectorAll("input"));
    if (inputs.some((n) => !n.reportValidity())) return;
    const button = by("lab-load");
    button.disabled = true;
    try {
      if (
        await apply(
          makeTemplate(
            selected,
            inputs.map((n) => n.valueAsNumber),
          ),
        )
      )
        d.close();
      else msg.textContent = tr("未替换模型", "Model unchanged");
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
  d.showModal();
}
export function mountKit(model, pose, tr, reset) {
  const host = by("ros-kit"),
    previous = reset ? null : readKit();
  const choices = channels(model),
    joints = jointRows(model, pose);
  host.innerHTML = `<div class="kit-top"><select id="kit-system" aria-label="ROS 2" class="number-field"></select><span></span></div>
 <details><summary>${tr("关节余量与传感器话题", "Joint margins & sensor topics")} · ${joints.length} / ${choices.length}</summary>
 <p>${tr("余量按当前姿态到最近 URDF 限位计算。连续关节没有位置限位。", "Margin to nearest position limit. Continuous joints have no stops.")}</p>
 <div class="kit-joints"></div>
 <p>${tr("按 Link 名称推测话题。勾选后随包导出，录制前核对驱动和 frame_id。", "Topic suggestions use link names. Check drivers and frame IDs before recording.")}</p>
 <div class="kit-streams"></div></details>
 <p>${tr("解压后在包目录执行", "Run inside extracted package")} <code>bash tools/preview.bash</code></p>`;
  const system = by("kit-system");
  for (const [key, name] of Object.entries(systems))
    system.add(new Option(name, key));
  system.value = previous?.target || "humble";
  host.querySelector(".kit-top span").textContent =
    tr("独立关节 ", "Independent ") +
    joints.filter((j) => !j.mimic).length +
    " · TF " +
    model.joints.length;
  for (const j of joints) {
    const row = document.createElement("div");
    row.textContent =
      j.name +
      "   " +
      (j.position?.toFixed(3) ?? "—") +
      " " +
      j.unit +
      "   Δ " +
      (j.margin?.toFixed(3) ?? "—") +
      (j.mimic ? " ↳ " + j.mimic : "");
    if (j.margin != null && j.margin <= 0) row.style.color = "var(--orange)";
    host.querySelector(".kit-joints").append(row);
  }
  for (const [i, r] of choices.entries()) {
    const row = document.createElement("label");
    row.innerHTML =
      '<input type="checkbox"><span></span><input class="number-field" type="text" maxlength="180">';
    const [use, topic] = row.querySelectorAll("input");
    const saved = previous?.streams[i];
    use.checked = saved?.enabled ?? true;
    topic.value = saved?.topic ?? r.topic;
    row.dataset.frame = r.frame;
    row.dataset.type = r.type;
    row.querySelector("span").textContent =
      r.type.split("/").pop() + " · " + r.frame;
    host.querySelector(".kit-streams").append(row);
  }
  if (!choices.length)
    host.querySelector(".kit-streams").textContent = tr(
      "未识别相机光学帧、IMU、雷达或车轮。可在导出后的 config/topics.json 添加。",
      "No known streams. Edit config/topics.json after export.",
    );
}
export function readKit() {
  const streams = Array.from(
    document.querySelectorAll(".kit-streams label"),
    (row) => ({
      enabled: row.firstChild.checked,
      topic: row.lastChild.value.trim(),
      frame: row.dataset.frame,
      type: row.dataset.type,
    }),
  );
  return { target: by("kit-system")?.value ?? "humble", streams };
}
export function kitForExport(model, current) {
  if (!current || !by("kit-system"))
    return { target: "humble", topics: checkTopics(channels(model)) };
  const { target, streams } = readKit();
  return {
    target,
    topics: checkTopics(
      streams
        .filter((s) => s.enabled)
        .map(({ topic, frame, type }) => ({ topic, frame, type })),
    ),
  };
}
