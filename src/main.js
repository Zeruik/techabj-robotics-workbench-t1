import {
  AxesHelper,
  Box3,
  Color,
  DirectionalLight,
  Euler,
  GridHelper,
  HemisphereLight,
  LoadingManager,
  Matrix4,
  Object3D,
  PCFShadowMap,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  Scene,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { setupRosPanel } from "./ros-panel.js";
import { openDraft } from "./draft-panel.js";
import { openLab } from "./ros-lab.js";
import { renderScale } from "./core/render-scale.js";
import {
  sampleBases,
  scanCandidate,
  preparePlan,
} from "./core/configuration.js";
import URDFLoader from "urdf-loader";
import { PointerURDFDragControls } from "urdf-loader/src/URDFDragControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { createCollisionEngine } from "./core/collision.js";
import { scanInput, startScan } from "./core/scan-task.js";
import {
  validateUrdf,
  renameLinkInDocument,
  setLinkMass,
  inspectGeometryVolume,
} from "./core/urdf.js";
import { resolveAsset, disposeRobot } from "./core/assets.js";
import { packProject, unpackProject } from "./core/project.js";
import { mountStudio } from "./studio/Studio.tsx";
import { openAssistant } from "./assistant.js";
import { makeTemplate } from "./core/ros-templates.js";
import { defaults, portableProject } from "./core/studio-project.js";
import { describeModel } from "./core/configuration.js";
import {
  buildIntegrationGuide,
  buildUnifiedPrompt,
} from "./core/integration.js";
import { renderContacts, selectionMarker } from "./contact-review.js";
import { homepage, version } from "../package.json";
import "./style.css";
import "./vekiro.css";

const $ = (id) => document.getElementById(id);
let studio, refreshStudio=()=>{};
function updateStudio(changes) {
  if (!robotDoc) return;
  const next=portableProject(describeModel(robotDoc), {...studio,...changes});
  if (JSON.stringify(studio)===JSON.stringify(next)) return;
  studio=next;
  dirty=true;
  recordHistory("Studio");
  refreshStudio();
}
let revision = "",
  unitreeModel = false;
let configurationState = "未配置",
  originalLinkNames = new Map(),
  linkOpacity = new Map(),
  cachedVisualVolumes = new Map();
const visualMaterialCopies = new WeakMap(),
  geometryVolumes = new WeakMap();
function setConfigState(value) {
  configurationState = value;
  const label = $("configuration-state");
  if (label) label.textContent = value;
}
let collisionEngine = null,
  loading = false,
  loadGeneration = 0,
  dirty = false,
  integrationGuide = "",
  integrationPrompt = "",
  integrationSummary = null,
  gizmo = null,
  gizmoProxy = null,
  gizmoJoint = null,
  rangeCandidates = new Map();
const viewport = $("viewport");
const scene = new Scene();
const markSelection = selectionMarker(scene);
scene.background = new Color("#0a0e13");
const camera = new PerspectiveCamera(42, 1, 0.01, 1000);
camera.position.set(2.6, -3.2, 2.35);
camera.up.set(0, 0, 1);
function createRenderer() {
  try {
    return new WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
  } catch (error) {
    const warning = document.createElement("main");
    warning.className = "file-warning-card";
    warning.setAttribute("role", "alert");
    const title = document.createElement("h1");
    title.textContent = "Vekiro · WebGL 2";
    warning.append(title);
    for (const message of [
      "此浏览器无法创建三维视图。请在新版 Edge 或 Chrome 中打开控制窗口显示的网址，检查图形加速设置和显卡驱动后重试。",
      "This browser could not create a 3D view. Open the launcher URL in a current Edge or Chrome browser with WebGL 2 and check graphics acceleration.",
      location.origin,
    ]) {
      const p = document.createElement("p");
      p.textContent = message;
      warning.append(p);
    }
    document.body.replaceChildren(warning);
    throw error;
  }
}
const renderer = createRenderer();
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = PCFShadowMap;
viewport.prepend(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0, 0.55);
controls.enableDamping = true;
const hemi = new HemisphereLight(0xe1f3ed, 0x252d2c, 2.0);
scene.add(hemi);
const key = new DirectionalLight(0xfff4de, 2.6);
key.position.set(3, -4, 7);
key.castShadow = true;
scene.add(key);
const fill = new DirectionalLight(0xb9ccff, 0.75);
fill.position.set(-4, 3, 4);
scene.add(fill);
const grid = new GridHelper(8, 40, 0x8f6147, 0x41413f);
grid.rotation.x = Math.PI / 2;
grid.position.z = 0;
scene.add(grid);
const axes = new AxesHelper(0.45);
scene.add(axes);
let robot = null,
  robotXml = null,
  robotDoc = null,
  currentName = "",
  meshFiles = [],
  selectedJoint = null,
  showCollision = false,
  toastTimer;
let savedJointValues = {},
  interferenceEnabled = true,
  collisionStop = false,
  dragControls = null,
  scanBusy = false;
let hiddenLinks = new Set(),
  history = [],
  historyIndex = -1,
  historyTimer = null,
  historySuppressed = false,
  jointAxes = {},
  rigidClusterByLink = new Map(),
  selectedLink = null,
  pointerDownPoint = null,
  errorLog = [],
  analysisGeneration = 0,
  activeScanId = 0,
  analysisReports = { joints: "", tcp: "" };
let language = localStorage.getItem("techabj-language") === "en" ? "en" : "zh",
  theme = localStorage.getItem("techabj-theme") === "light" ? "light" : "dark",
  currentInfoKind = null;

let framePending = false;
let scanTask = null;
const resolution = renderScale(renderer, requestRender, viewport, tr);
function requestRender() {
  if (framePending) return;
  framePending = true;
  requestAnimationFrame((now) => {
    framePending = false;
    if (loading || (scanBusy && !scanTask) || document.hidden) return;
    controls.update();
    markSelection(selectedLink ? robot?.links[selectedLink] : null);
    resolution.beforeFrame(now);
    renderer.render(scene, camera);
  });
}
controls.addEventListener("change", requestRender);
controls.addEventListener("change", resolution.motion);
document.addEventListener("visibilitychange", requestRender);
renderer.domElement.addEventListener("webglcontextrestored", requestRender);
function resize() {
  const r = viewport.getBoundingClientRect();
  if (!r.width || !r.height) return;
  camera.aspect = r.width / r.height;
  camera.updateProjectionMatrix();
  renderer.setSize(r.width, r.height, false);
  requestRender();
}
// Defer canvas buffer changes until layout notifications have finished.
new ResizeObserver(() => requestAnimationFrame(resize)).observe(viewport);
resize();
dragControls = new PointerURDFDragControls(scene, camera, renderer.domElement);
dragControls.onHover = () => {
  renderer.domElement.style.cursor = "grab";
};
dragControls.onUnhover = () => {
  renderer.domElement.style.cursor = "";
};
dragControls.onDragStart = (joint) => {
  collisionStop = false;
  controls.enabled = false;
  renderer.domElement.style.cursor = "grabbing";
  selectJoint(joint.urdfName);
};
dragControls.onDragEnd = () => {
  controls.enabled = true;
  renderer.domElement.style.cursor = "";
};
dragControls.updateJoint = (joint, angle) =>
  setJointAngle(joint.urdfName, angle);
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
function setStatus(message) {
  $("status-message").textContent = message;
  const state = $("system-status");
  if (state)
    state.textContent = /失败|错误/.test(message)
      ? "FAULT"
      : /干涉|碰撞/.test(message)
        ? "ALERT"
        : /扫描|正在/.test(message)
          ? /完成|已停止/.test(message)
            ? "READY"
            : "BUSY"
          : "READY";
  if (
    /导入失败|错误|干涉停测|碰撞.*(回退|终止|失败)|自动配置失败|异常/.test(
      message,
    )
  )
    appendError(message);
}
function appendError(message) {
  errorLog.unshift({ message, time: new Date() });
  errorLog = errorLog.slice(0, 100);
  $("error-count").textContent = String(errorLog.length);
  const list = $("error-log-list");
  list.replaceChildren();
  errorLog.forEach((entry) => {
    const item = document.createElement("li"),
      time = document.createElement("time");
    time.dateTime = entry.time.toISOString();
    time.textContent = entry.time.toLocaleString();
    const detail = document.createElement("span");
    detail.textContent = entry.message;
    item.append(time, detail);
    list.append(item);
  });
  $("error-log-empty").classList.toggle("hidden", errorLog.length > 0);
}
function xmlText() {
  return new XMLSerializer().serializeToString(robotDoc);
}
function split3(value, fallback = [0, 0, 0]) {
  const nums = String(value || "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return nums.length === 3 && nums.every(Number.isFinite) ? nums : fallback;
}
function validateXml(doc) {
  return validateUrdf(doc);
}
function updateValidation() {
  if (!robotDoc) return;
  const result = validateXml(robotDoc);
  const hasIssues = result.errors.length + result.warnings.length > 0;
  const icon = $("validation-summary").querySelector(".check-icon");
  icon.classList.toggle("warning", hasIssues);
  icon.textContent = hasIssues ? "!" : "✓";
  $("validation-summary").lastElementChild.textContent =
    result.errors[0] || result.warnings[0] || "URDF 结构检查通过";
  $("model-stats").textContent =
    `${result.links} links · ${result.joints} joints`;
  return result;
}
function configureMeshPaths(loader, files) {
  loader.manager.setURLModifier((url) => resolveAsset(url, files).url);
  loader.loadMeshCb = (path, manager, material, done) => {
    if (/\.obj$/i.test(path)) {
      new OBJLoader(manager).load(
        path,
        (obj) => {
          if (material)
            obj.traverse((n) => {
              if (n.isMesh) n.material = material;
            });
          done(obj);
        },
        undefined,
        (err) => done(null, err),
      );
    } else if (/\.(dae|stl)$/i.test(path))
      loader.defaultMeshLoader(path, manager, material, done);
    else throw Error("Unsupported mesh: " + path.split("/").at(-1));
  };
  loader.parseCollision = true;
}
async function loadRobot(
  text,
  name = "robot.urdf",
  files = meshFiles,
  autoConfigure = true,
  preserveOriginalNames = false,
  options = {},
) {
  if (scanBusy) return false;
  const generation = ++loadGeneration;
  let candidate = null;
  resetIntegrationFlow();
  loading = true;
  setScanBusy(false);
  setStatus("正在加载并验证模型资源…");
  try {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror") || /<!DOCTYPE|<!ENTITY/i.test(text))
      throw new Error("Invalid XML or unsupported document declaration");
    const validation = validateXml(doc);
    if (validation.errors.length)
      throw new Error(validation.errors.join(" · "));
    for (const n of doc.querySelectorAll("mesh[filename], texture[filename]"))
      resolveAsset(n.getAttribute("filename"), files);
    const manager = new LoadingManager(),
      failures = [];
    let timeout;
    const ready = new Promise((resolve, reject) => {
      manager.onLoad = resolve;
      manager.onError = (url) => failures.push(String(url).split("/").at(-1));
      timeout = setTimeout(
        () => reject(new Error("Mesh loading timed out (30 s)")),
        30000,
      );
    });
    const loader = new URDFLoader(manager);
    loader.packages = (pkg) => pkg;
    configureMeshPaths(loader, files);
    manager.itemStart("model-sentinel");
    try {
      const renderDoc = doc.cloneNode(true);
      for (const n of renderDoc.querySelectorAll("axis[xyz]"))
        n.setAttribute("xyz", n.getAttribute("xyz").trim());
      candidate = loader.parse(renderDoc);
      manager.itemEnd("model-sentinel");
      await ready;
    } finally {
      clearTimeout(timeout);
    }
    if (failures.length)
      throw new Error("Missing or unreadable assets: " + failures.join(", "));
    if (generation !== loadGeneration) {
      disposeRobot(candidate);
      for (const asset of files)
        if (
          asset.url?.startsWith("blob:") &&
          !meshFiles.some((f) => f.url === asset.url)
        )
          URL.revokeObjectURL(asset.url);
      return false;
    }
    for (const j of Object.values(candidate.joints)) {
      if (
        j.mimicJoint ||
        !["revolute", "prismatic", "continuous"].includes(j.jointType)
      )
        continue;
      const { lower, upper } = j.limit;
      j.setJointValue(
        j.jointType === "continuous" || (lower <= 0 && upper >= 0)
          ? 0
          : (lower + upper) / 2,
      );
    }
    const candidateEngine = createCollisionEngine(candidate, doc);
    candidateEngine.getDiagnostics();
    detachGizmo();
    collisionEngine?.dispose();
    if (robot) {
      scene.remove(robot);
      disposeRobot(robot);
    }
    for (const asset of meshFiles)
      if (
        !files.some((f) => f.url === asset.url) &&
        asset.url.startsWith("blob:")
      )
        URL.revokeObjectURL(asset.url);
    revision = crypto.randomUUID();
    unitreeModel =
      options.snapshot?.unitree === true ||
      !!options.unitree ||
      !!(
        options.keepHistory &&
        unitreeModel &&
        options.snapshot?.unitree === undefined
      );
    robot = candidate;
    robotDoc = doc;
    studio=portableProject(describeModel(doc),options.snapshot?.studio ?? (options.keepHistory ? studio : null));
    robotXml = new XMLSerializer().serializeToString(doc);
    currentName = name;
    meshFiles = files;
    collisionStop = false;
    savedJointValues = {};
    hiddenLinks = new Set();
    linkOpacity = new Map();
    cachedVisualVolumes = new Map();
    selectedJoint = null;
    selectedLink = null;
    jointAxes = {};
    if (!preserveOriginalNames)
      originalLinkNames = new Map(
        [...doc.documentElement.children]
          .filter((n) => n.tagName === "link")
          .map((n) => [n.getAttribute("name"), n.getAttribute("name")]),
      );
    rigidClusterByLink = buildRigidClusters(doc);
    robot.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    for (const [jointName, joint] of Object.entries(robot.joints)) {
      const marker = new AxesHelper(0.09);
      marker.visible = false;
      joint.add(marker);
      jointAxes[jointName] = marker;
    }
    scene.add(robot);
    robot.updateMatrixWorld(true);
    collisionEngine = candidateEngine;
    if (options.snapshot) applySnapshotView(options.snapshot);
    syncVisibility();
    buildTree();
    populateMassTargets();
    populateTcpTargets(!!options.keepHistory);
    updateValidation();
    frameModel();
    $("drop-hint").classList.add("hidden");
    $("model-name").textContent = name === "Unitree Go2 · 官方描述" ? tr(name, "Unitree Go2 · official model") : name;
    $("robot-label").textContent =
      doc.documentElement.getAttribute("name") || name;
    $("robot-summary").textContent =
      `${validation.links} links · ${validation.joints} joints`;
    $("source-editor").value = robotXml;
    $("source-dirty").textContent = "";
    $("source-panel").classList.add("hidden");
    $("inspector-content").replaceChildren();
    analysisReports = { joints: "", tcp: "" };
    rangeCandidates.clear();
    renderScanResults();
    setConfigState(options.snapshot?.configuration || "未配置");
    if (!options.keepHistory) resetHistory();
    dirty = options.keepHistory || false;
    setStatus(`已加载 ${name}`);
    return true;
  } catch (error) {
    if (candidate && candidate !== robot) disposeRobot(candidate);
    for (const asset of files)
      if (
        !meshFiles.some((f) => f.url === asset.url) &&
        asset.url.startsWith("blob:")
      )
        URL.revokeObjectURL(asset.url);
    setStatus(`导入失败：${error.message}`);
    toast(error.message);
    return false;
  } finally {
    if (generation === loadGeneration) {
      loading = false;
      setScanBusy(false);
      if (candidate && robot === candidate && autoConfigure)
        queueMicrotask(() => autoConfigureRobot());
    }
  }
}
function frameModel() {
  requestRender();
  if (!robot) return;
  const bounds = new Box3();
  robot.updateMatrixWorld(true);
  robot.traverse((node) => {
    if (!node.isMesh || !node.geometry?.attributes?.position) return;
    if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
    bounds.union(
      node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld),
    );
  });
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new Vector3()),
    size = bounds.getSize(new Vector3()),
    span = Math.max(size.x, size.y, size.z, 0.02);
  controls.target.copy(center);
  grid.position.set(center.x, center.y, bounds.min.z - span * 0.005);
  grid.scale.setScalar(span * 0.65);
  axes.scale.setScalar(span * 0.72);
  for (const marker of Object.values(jointAxes))
    marker.scale.setScalar(span * 1.2);
  const distance = span * Math.max(1.24, 1.12 / Math.max(0.1, camera.aspect));
  camera.position.set(
    center.x + distance * 0.9,
    center.y - distance * 1.1,
    center.z + distance * 0.8,
  );
  camera.near = Math.max(span / 1000, 0.001);
  camera.far = span * 100;
  camera.updateProjectionMatrix();
  controls.update();
}
function buildTree() {
  const tree = $("structure-tree");
  tree.replaceChildren();
  if (!robotDoc) return;
  const links = [...robotDoc.querySelectorAll(":scope > link")],
    joints = [...robotDoc.querySelectorAll(":scope > joint")];
  const groups = new Map();
  for (const joint of joints) {
    const parent = joint.querySelector("parent")?.getAttribute("link");
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent).push(joint);
  }
  const linkGroup = document.createElement("section");
  linkGroup.className = "tree-group";
  const caption = document.createElement("div");
  caption.className = "tree-caption";
  caption.textContent = `Links · ${links.length}`;
  linkGroup.append(caption);
  for (const link of links) {
    const linkName = link.getAttribute("name") || "link";
    const row = document.createElement("div");
    row.className = "tree-row link-row";
    row.dataset.name = linkName;
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") selectLink(linkName);
    });
    row.innerHTML = `<span class="tree-icon">▱</span><span class="tree-link-name">${escapeHtml(linkName)}</span><button type="button" class="visibility-toggle" title="隐藏零部件" aria-label="隐藏 ${escapeHtml(linkName)}">◉</button>`;
    row.addEventListener("click", () => selectLink(linkName));
    row
      .querySelector(".visibility-toggle")
      .addEventListener("click", (event) => {
        event.stopPropagation();
        toggleLinkVisibility(linkName, event.currentTarget);
      });
    linkGroup.append(row);
    for (const joint of groups.get(link.getAttribute("name")) || []) {
      const jrow = document.createElement("div");
      jrow.className = "tree-row joint";
      jrow.dataset.joint = joint.getAttribute("name");
      jrow.tabIndex = 0;
      jrow.title = jrow.dataset.joint;
      jrow.dataset.noTranslate = "";
      jrow.setAttribute("role", "button");
      jrow.addEventListener("keydown", (e) => {
        if (e.key === "Enter") selectJoint(jrow.dataset.joint);
      });
      jrow.innerHTML = `<span class="tree-indent"></span><span class="tree-icon">⌁</span><span>${escapeHtml(joint.getAttribute("name") || "joint")}</span><span class="tree-badge">${escapeHtml(joint.getAttribute("type") || "")}</span>`;
      jrow.addEventListener("click", () =>
        selectJoint(joint.getAttribute("name")),
      );
      linkGroup.append(jrow);
    }
  }
  tree.append(linkGroup);
  syncVisibility();
}
function signedGeometryVolume(geometry) {
  if (!geometryVolumes.has(geometry)) {
    const result = inspectGeometryVolume(geometry);
    geometryVolumes.set(geometry, result.suitable ? result.volume : 0);
  }
  return geometryVolumes.get(geometry);
}
function visualVolumeForLink(name) {
  const link = robot.links[name];
  if (!link) return 0;
  link.updateWorldMatrix(true, true);
  let total = 0;
  for (const visual of link.children.filter((child) => child.isURDFVisual))
    visual.traverse((mesh) => {
      if (mesh.isMesh && mesh.geometry?.attributes?.position) {
        mesh.updateWorldMatrix(true, false);
        total +=
          signedGeometryVolume(mesh.geometry) *
          Math.abs(mesh.matrixWorld.determinant());
      }
    });
  cachedVisualVolumes.set(name, total);
  return total;
}
function populateMassTargets() {
  const host = $("mass-link-list");
  if (!host || !robot) return;
  host.replaceChildren();
  let count = 0;
  for (const name of Object.keys(robot.links)) {
    const volume = visualVolumeForLink(name);
    if (volume <= 1e-12) continue;
    const label = document.createElement("label");
    label.className = "check-field mass-target";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.dataset.link = name;
    const text = document.createElement("span");
    text.textContent = name;
    label.append(input, text);
    host.append(label);
    count++;
  }
  if (!count) host.textContent = "没有检测到可用于体积估算的视觉网格";
}
function visualBounds(link) {
  const box = new Box3();
  link.updateWorldMatrix(true, true);
  const inverse = link.matrixWorld.clone().invert();
  for (const visual of link.children.filter((c) => c.isURDFVisual))
    visual.traverse((mesh) => {
      if (!mesh.isMesh) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      box.union(
        mesh.geometry.boundingBox
          .clone()
          .applyMatrix4(
            new Matrix4().multiplyMatrices(inverse, mesh.matrixWorld),
          ),
      );
    });
  return {
    size: box.getSize(new Vector3()).toArray(),
    center: box.getCenter(new Vector3()).toArray(),
  };
}
function distributeMassByVolume() {
  if (scanBusy || loading) return;
  const total = Number($("total-mass").value);
  if (!Number.isFinite(total) || total <= 0)
    return toast("请输入大于 0 的总质量（kg）");
  const targets = [...document.querySelectorAll(".mass-target input:checked")]
    .map((input) => input.dataset.link)
    .filter((name) => cachedVisualVolumes.get(name) > 0);
  const volume = targets.reduce(
    (sum, name) => sum + cachedVisualVolumes.get(name),
    0,
  );
  if (!targets.length || volume <= 0)
    return toast("请至少勾选一个封闭网格 Link");
  flushHistory();
  const backup = xmlText();
  try {
    for (const name of targets) {
      const node = [...robotDoc.documentElement.children].find(
        (n) => n.tagName === "link" && n.getAttribute("name") === name,
      );
      setLinkMass(
        node,
        (total * cachedVisualVolumes.get(name)) / volume,
        visualBounds(robot.links[name]),
      );
    }
    commitDocument("质量分配");
    $("mass-result").textContent =
      `${total} kg · ${targets.length} Links. ` +
      tr(
        "原有惯量按质量同比缩放；新惯量使用包围盒估算。",
        "Existing inertia scaled with mass; new inertia uses a box estimate.",
      );
  } catch (error) {
    robotDoc = new DOMParser().parseFromString(backup, "application/xml");
    toast(error.message);
  }
}
function escapeHtml(text) {
  return String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
function toggleLinkVisibility(name) {
  if (!robot?.links[name] || scanBusy || loading) return;
  hiddenLinks.has(name) ? hiddenLinks.delete(name) : hiddenLinks.add(name);
  syncVisibility();
  recordHistory("可见性");
  if (selectedLink === name) selectLink(name);
}
function syncVisibility() {
  requestRender();
  for (const [name, link] of Object.entries(robot?.links || {})) {
    for (const child of link.children) {
      if (child.isURDFVisual)
        child.visible = !showCollision && !hiddenLinks.has(name);
      if (child.isURDFCollider)
        child.visible = showCollision && !hiddenLinks.has(name);
    }
    const eye = document.querySelector(
      `.link-row[data-name="${CSS.escape(name)}"] .visibility-toggle`,
    );
    if (eye) {
      eye.textContent = hiddenLinks.has(name) ? "○" : "◉";
      eye.setAttribute("aria-pressed", String(!hiddenLinks.has(name)));
      eye.title = hiddenLinks.has(name) ? "显示零部件" : "隐藏零部件";
    }
  }
}
function buildRigidClusters(doc) {
  const parents = new Map(
    [...doc.querySelectorAll(":scope > link")].map((n) => [
      n.getAttribute("name"),
      n.getAttribute("name"),
    ]),
  );
  const find = (x) => {
    const p = parents.get(x);
    if (p === undefined) return x;
    if (p === x) return x;
    const root = find(p);
    parents.set(x, root);
    return root;
  };
  for (const joint of doc.querySelectorAll(":scope > joint"))
    if (joint.getAttribute("type") === "fixed") {
      const a = joint.querySelector("parent")?.getAttribute("link"),
        b = joint.querySelector("child")?.getAttribute("link");
      if (parents.has(a) && parents.has(b)) parents.set(find(b), find(a));
    }
  return new Map([...parents.keys()].map((name) => [name, find(name)]));
}
function jointSnapshot() {
  return Object.fromEntries(
    Object.entries(robot?.joints || {})
      .filter(([, j]) => j.jointType !== "fixed")
      .map(([name, j]) => [name, [...j.jointValue]]),
  );
}
function configSnapshot() {
  return {
    studio,
    xml: xmlText(),
    angles: jointSnapshot(),
    hidden: [...hiddenLinks],
    opacity: [...linkOpacity],
    originals: [...originalLinkNames],
    unitree: unitreeModel,
    configuration: configurationState,
  };
}
function applySnapshotView(snapshot) {
  if (snapshot.studio) studio=portableProject(describeModel(robotDoc),snapshot.studio);
  for (const [name, value] of Object.entries(snapshot.angles || {})) {
    const j = robot.joints[name];
    if (
      !j ||
      j.mimicJoint ||
      !Array.isArray(value) ||
      !value.every(Number.isFinite)
    )
      continue;
    const pose = [...value];
    if (["prismatic", "revolute"].includes(j.jointType))
      pose[0] = Math.max(j.limit.lower, Math.min(j.limit.upper, pose[0]));
    j.setJointValue(...pose);
  }
  hiddenLinks = new Set((snapshot.hidden || []).filter((n) => robot.links[n]));
  originalLinkNames = new Map(snapshot.originals || []);
  for (const [name, opacity] of snapshot.opacity || [])
    if (Number.isFinite(opacity)) applyLinkOpacity(name, opacity, false);
  savedJointValues = Object.fromEntries(
    Object.entries(robot.joints).map(([name, j]) => [name, j.angle]),
  );
  robot.updateMatrixWorld(true);
}
function commitDocument(label) {
  studio=portableProject(describeModel(robotDoc),studio);
  requestRender();
  revision = crypto.randomUUID();
  resetIntegrationFlow();
  robotXml = xmlText();
  $("source-editor").value = robotXml;
  $("source-dirty").textContent = "";
  updateValidation();
  analysisReports = { joints: "", tcp: "" };
  rangeCandidates.clear();
  renderScanResults();
  setConfigState("已配置");
  dirty = true;
  recordHistory(label);
}
function resetHistory() {
  clearTimeout(historyTimer);
  historyTimer = null;
  history = [
    { label: "模型初始配置", snapshot: configSnapshot(), time: Date.now() },
  ];
  historyIndex = 0;
  renderTimeline();
  updateHistoryButtons();
}
function renderTimeline() {
  const host = $("configuration-timeline");
  if (!host) return;
  host.replaceChildren();
  history.forEach((entry, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `timeline-step${index === historyIndex ? " active" : ""}`;
    button.textContent =
      index === 0 ? "起点" : `步骤 ${index} · ${entry.label}`;
    button.title =
      index === 0 ? "模型初始姿态" : `配置步骤 ${index}：${entry.label}`;
    button.setAttribute(
      "aria-current",
      index === historyIndex ? "step" : "false",
    );
    button.addEventListener("click", () => restoreHistory(index));
    host.append(button);
  });
  host.scrollLeft = host.scrollWidth;
}
function updateHistoryButtons() {
  $("undo-config").disabled = scanBusy || loading || historyIndex <= 0;
  $("redo-config").disabled =
    scanBusy || loading || historyIndex >= history.length - 1;
}
function flushHistory() {
  if (!historyTimer) return;
  clearTimeout(historyTimer);
  historyTimer = null;
  recordHistoryNow();
}
function recordHistory(label) {
  if (historySuppressed || scanBusy) return;
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => {
    historyTimer = null;
    recordHistoryNow(label);
  }, 220);
}
function recordHistoryNow(label = "配置") {
  if (historySuppressed || !robot) return;
  const snapshot = configSnapshot();
  if (
    JSON.stringify(snapshot) === JSON.stringify(history[historyIndex]?.snapshot)
  )
    return;
  history = history.slice(0, historyIndex + 1);
  history.push({ label, snapshot, time: Date.now() });
  if (history.length > 80) history.splice(1, 1);
  historyIndex = history.length - 1;
  dirty = true;
  renderTimeline();
  updateHistoryButtons();
}
async function restoreHistory(index) {
  if (scanBusy || loading || historySuppressed) return;
  flushHistory();
  if (index < 0 || index >= history.length || !robot) return;
  const entry = history[index],
    joint = selectedJoint,
    link = selectedLink;
  historySuppressed = true;
  try {
    if (entry.snapshot.xml !== xmlText()) {
      if (
        !(await loadRobot(
          entry.snapshot.xml,
          currentName,
          meshFiles,
          false,
          true,
          { snapshot: entry.snapshot, keepHistory: true },
        ))
      )
        return;
    } else {
      for (const name of [...linkOpacity.keys()]) resetLinkOpacity(name, false);
      applySnapshotView(entry.snapshot);
      refreshStudio();
      syncVisibility();
    }
    setConfigState(entry.snapshot.configuration);
    historyIndex = index;
    if (joint && robot.joints[joint]) selectJoint(joint);
    else if (link && robot.links[link]) selectLink(link);
    analysisReports = { joints: "", tcp: "" };
    rangeCandidates.clear();
    resetIntegrationFlow();
    renderScanResults();
    dirty = true;
    renderTimeline();
    updateHistoryButtons();
    setStatus(`已恢复：${entry.label}`);
  } finally {
    historySuppressed = false;
  }
}
function undoConfig() {
  flushHistory();
  if (historyIndex > 0) restoreHistory(historyIndex - 1);
}
function redoConfig() {
  flushHistory();
  if (historyIndex < history.length - 1) restoreHistory(historyIndex + 1);
}
function jointDetails(name) {
  const node = [...robotDoc.querySelectorAll(":scope > joint")].find(
    (j) => j.getAttribute("name") === name,
  );
  const live = robot?.joints?.[name];
  if (!node || !live) return null;
  const type = node.getAttribute("type"),
    limit = node.querySelector("limit"),
    continuous = type === "continuous";
  let lower = continuous
      ? -Math.PI
      : Number(limit?.getAttribute("lower") ?? -Math.PI),
    upper = continuous
      ? Math.PI
      : Number(limit?.getAttribute("upper") ?? Math.PI);
  if (!Number.isFinite(lower)) lower = -Math.PI;
  if (!Number.isFinite(upper)) upper = Math.PI;
  if (upper < lower) {
    lower = -Math.PI;
    upper = Math.PI;
  }
  const scannable =
    !node.querySelector("mimic") &&
    (continuous ||
      (["prismatic", "revolute"].includes(type) &&
        limit?.hasAttribute("lower") &&
        limit.hasAttribute("upper") &&
        lower < upper));
  return {
    node,
    live,
    scannable,
    type,
    lower,
    upper,
    continuous,
    parent: node.querySelector("parent")?.getAttribute("link"),
    child: node.querySelector("child")?.getAttribute("link"),
    axis: split3(node.querySelector("axis")?.getAttribute("xyz"), [1, 0, 0]),
    limit,
  };
}
function showJointInspector(name) {
  selectedJoint = name;
  const d = jointDetails(name),
    host = $("inspector-content");
  if (!d) return;
  const initial = d.live.angle ?? 0,
    speed = d.limit?.getAttribute("velocity") ?? "",
    effort = d.limit?.getAttribute("effort") ?? "";
  host.innerHTML = `<div class="field-label">关节属性</div><div class="property-card"><div class="property-title">${escapeHtml(name)}</div><div class="property-sub">${escapeHtml(d.type)} · ${escapeHtml(d.parent || "?")} → ${escapeHtml(d.child || "?")}</div><div class="joint-value"><span id="joint-number">${initial.toFixed(3)}</span><small>${d.type === "prismatic" ? "m" : "rad"}</small></div><input id="joint-range" class="range" type="range" min="${d.lower}" max="${d.upper}" step="0.001" value="${initial}" ${d.type === "fixed" ? "disabled" : ""}><div class="range-ends"><span>${d.lower.toFixed(2)}</span><span>${d.upper.toFixed(2)}</span></div><button id="joint-sweep" class="button button-small full-width sweep-button">扫描活动角度</button><pre id="joint-scan-result" class="joint-scan-result hidden"></pre></div><div class="field-label">旋转轴 · XYZ</div><div class="property-card"><div class="axis-inputs"><label>X<input id="axis-x" class="number-field" type="number" step="0.01" value="${d.axis[0]}"></label><label>Y<input id="axis-y" class="number-field" type="number" step="0.01" value="${d.axis[1]}"></label><label>Z<input id="axis-z" class="number-field" type="number" step="0.01" value="${d.axis[2]}"></label></div><div class="axis-presets"><button class="button button-small axis-preset" data-axis="1,0,0">X</button><button class="button button-small axis-preset" data-axis="0,1,0">Y</button><button class="button button-small axis-preset" data-axis="0,0,1">Z</button><button id="axis-apply" class="button button-small">应用轴向</button></div><div class="property-sub">单个 URDF revolute joint 有一个轴。多轴动作通过关节链组合。</div></div><div class="field-label">关节限制 · 可选</div><div class="property-card"><label class="check-field"><input type="checkbox" data-limit="velocity" ${speed !== "" ? "checked" : ""}><span>速度上限 · ${d.type === "prismatic" ? "m/s" : "rad/s"}</span></label><input class="number-field limit-input" data-limit-input="velocity" type="number" min="0" step="0.01" placeholder="留空沿用默认" value="${escapeHtml(speed)}" ${speed === "" ? "disabled" : ""}><label class="check-field"><input type="checkbox" data-limit="effort" ${effort !== "" ? "checked" : ""}><span>最大扭矩 / 推力 · N·m 或 N</span></label><input class="number-field limit-input" data-limit-input="effort" type="number" min="0" step="0.1" placeholder="留空沿用默认" value="${escapeHtml(effort)}" ${effort === "" ? "disabled" : ""}><div class="property-sub">勾选并填值后写入 URDF；留空则不写该限制。</div></div><div class="field-label">连接 Link</div><div class="property-card"><div class="property-title">${escapeHtml(d.parent || "?")} → ${escapeHtml(d.child || "?")}</div><div class="property-sub">父节点 · 子节点</div></div>`;
  const range = $("joint-range");
  if (range) range.disabled = scanBusy || !d.scannable;
  $("joint-sweep").disabled = scanBusy || !d.scannable;
  if (!d.scannable) {
    $("joint-scan-result").classList.remove("hidden");
    $("joint-scan-result").textContent = tr(
      "仅独立、有限位的活动关节或连续关节可扫描。缺少位置限位时，请在 ROS 2 / AI 中设置。",
      "Only independent joints with a movable range or continuous joints can be scanned. Set missing bounds in ROS 2 / AI.",
    );
  }
  range?.addEventListener("input", () =>
    setJointAngle(name, Number(range.value)),
  );
  $("joint-sweep")?.addEventListener("click", () => scanOneJointRange(name));
  $("axis-apply")?.addEventListener("click", () =>
    applyJointAxis(
      name,
      [$("axis-x").value, $("axis-y").value, $("axis-z").value].map(Number),
    ),
  );
  document
    .querySelectorAll(".axis-preset")
    .forEach((button) =>
      button.addEventListener("click", () =>
        applyJointAxis(name, button.dataset.axis.split(",").map(Number)),
      ),
    );
  document.querySelectorAll("[data-limit]").forEach((check) => {
    const input = document.querySelector(
      `[data-limit-input="${check.dataset.limit}"]`,
    );
    check.addEventListener("change", () => {
      input.disabled = !check.checked;
      if (!check.checked) {
        input.value = "";
        writeJointLimit(d.node, check.dataset.limit, "");
      }
    });
    input.addEventListener("change", () =>
      writeJointLimit(d.node, check.dataset.limit, input.value),
    );
  });
}
function selectJoint(name) {
  requestRender();
  if (!name) return;
  selectedLink = null;
  selectedJoint = name;
  Object.entries(jointAxes).forEach(([jointName, axes]) => {
    axes.visible = jointName === name;
  });
  document
    .querySelectorAll(".tree-row.selected")
    .forEach((el) => el.classList.remove("selected"));
  const row = [...document.querySelectorAll(".tree-row.joint")].find(
    (el) => el.dataset.joint === name,
  );
  row?.classList.add("selected");
  detachGizmo();
  showJointInspector(name);
  addOriginEditor(name);
  if (scanBusy) setScanBusy(true);
}
function selectLink(name) {
  requestRender();
  const link = robot?.links?.[name];
  if (!link) return;
  detachGizmo();
  selectedLink = name;
  selectedJoint = null;
  Object.values(jointAxes).forEach((axes) => (axes.visible = false));
  document
    .querySelectorAll(".tree-row.selected")
    .forEach((el) => el.classList.remove("selected"));
  document
    .querySelector(`.tree-row.link-row[data-name="${CSS.escape(name)}"]`)
    ?.classList.add("selected");
  const hidden = hiddenLinks.has(name),
    host = $("inspector-content"),
    associated = movableJoints().filter(
      (d) => d.parent === name || d.child === name,
    );
  const jointCards = associated.length
    ? `<div class="field-label">关联关节 · ${associated.length}</div>${associated.map((d) => `<div class="property-card linked-joint-card"><div class="property-title">${escapeHtml(d.node.getAttribute("name"))}</div><div class="property-sub">${escapeHtml(d.type)} · ${d.lower.toFixed(2)}…${d.upper.toFixed(2)} ${d.type === "prismatic" ? "m" : "rad"}</div><button class="button button-small full-width linked-joint-scan" data-joint="${escapeHtml(d.node.getAttribute("name"))}">选择并扫描活动角度</button></div>`).join("")}`
    : '<div class="property-sub">此 Link 没有关联的可动关节。</div>';
  const opacity = linkOpacity.get(name) ?? 1;
  host.innerHTML = `<div class="field-label">零部件</div><div class="property-card"><div class="property-title">${escapeHtml(name)}</div><div class="property-sub">Link · URDF 名称</div><button id="inspector-link-visibility" class="button button-small full-width" aria-pressed="${!hidden}">${hidden ? "显示零部件" : "隐藏零部件"}</button><label class="field-label" for="link-rename">重命名零部件</label><input id="link-rename" class="number-field" maxlength="64" value="${escapeHtml(name)}"><div class="axis-presets"><button id="apply-link-name" class="button button-small">应用名称</button><button id="reset-link-name" class="button button-small">恢复名称默认</button></div><label class="field-label" for="link-opacity">透明度 · <span id="link-opacity-value">${Math.round(opacity * 100)}%</span></label><input id="link-opacity" class="range" type="range" min="0.1" max="1" step="0.05" value="${opacity}"><button id="reset-link-opacity" class="button button-small full-width">恢复默认透明度</button></div>${jointCards}`;
  $("inspector-link-visibility").addEventListener("click", (event) =>
    toggleLinkVisibility(name, event.currentTarget),
  );
  $("apply-link-name").addEventListener("click", () =>
    renameLink(name, $("link-rename").value),
  );
  $("link-rename").addEventListener("keydown", (event) => {
    if (event.key === "Enter") renameLink(name, event.currentTarget.value);
  });
  $("reset-link-name").addEventListener("click", () =>
    renameLink(name, originalLinkNames.get(name) ?? name),
  );
  $("link-opacity").addEventListener("input", (event) => {
    applyLinkOpacity(name, Number(event.currentTarget.value));
    $("link-opacity-value").textContent =
      `${Math.round(Number(event.currentTarget.value) * 100)}%`;
    recordHistory("透明度");
  });
  $("reset-link-opacity").addEventListener("click", () => {
    resetLinkOpacity(name);
    $("link-opacity").value = "1";
    $("link-opacity-value").textContent = "100%";
  });
  const incoming = [...robotDoc.querySelectorAll(":scope > joint")].find(
    (j) => j.querySelector("child")?.getAttribute("link") === name,
  );
  if (incoming) addOriginEditor(incoming.getAttribute("name"));
  if (scanBusy) setScanBusy(true);
  host.querySelectorAll(".linked-joint-scan").forEach((button) =>
    button.addEventListener("click", () => {
      const jointName = button.dataset.joint;
      selectJoint(jointName);
      scanOneJointRange(jointName);
    }),
  );
}
function writeJointLimit(node, key, value) {
  if (scanBusy || loading) return;
  if (value !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0))
    return toast("限制必须是非负数");
  let limit = node.querySelector(":scope > limit");
  if (!limit) {
    limit = robotDoc.createElement("limit");
    node.append(limit);
  }
  if (value === "") limit.removeAttribute(key);
  else limit.setAttribute(key, String(Number(value)));
  commitDocument("关节限制");
}
function applyJointAxis(name, values) {
  if (scanBusy || loading) return;
  const magnitude = Math.hypot(...values);
  if (!values.every(Number.isFinite) || magnitude < 1e-8)
    return toast("轴向量必须是非零数字");
  const axis = values.map((v) => v / magnitude),
    d = jointDetails(name);
  if (!d) return;
  let element = d.node.querySelector(":scope > axis");
  if (!element) {
    element = robotDoc.createElement("axis");
    d.node.append(element);
  }
  element.setAttribute("xyz", axis.join(" "));
  d.live.axis.set(...axis);
  const value = [...d.live.jointValue];
  d.live.jointValue.fill(NaN);
  d.live.setJointValue(...value);
  robot.updateMatrixWorld(true);
  commitDocument("轴向");
  showJointInspector(name);
  addOriginEditor(name);
}
function selectLinkAtPointer(event) {
  if (!robot || scanBusy || loading || gizmo?.dragging) return;
  const rect = renderer.domElement.getBoundingClientRect(),
    point = new Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    ),
    ray = new Raycaster();
  ray.setFromCamera(point, camera);
  const hits = ray.intersectObject(robot, true);
  const links = new Map(
    Object.entries(robot.links).map(([name, object]) => [object, name]),
  );
  for (const hit of hits) {
    let visible = true;
    for (let p = hit.object; p; p = p.parent) if (!p.visible) visible = false;
    if (!visible) continue;
    let node = hit.object;
    while (node && !links.has(node)) node = node.parent;
    if (node) {
      selectLink(links.get(node));
      return;
    }
  }
}
function renameLink(current, next) {
  if (scanBusy || loading) return;
  next = next.trim();
  if (current === next) return;
  try {
    renameLinkInDocument(robotDoc, current, next);
  } catch (error) {
    return toast(error.message);
  }
  const original = originalLinkNames.get(current) ?? current;
  originalLinkNames.delete(current);
  originalLinkNames.set(next, original);
  const link = robot.links[current];
  delete robot.links[current];
  robot.links[next] = link;
  link.name = next;
  link.urdfName = next;
  if (robot.frames?.[current]) {
    delete robot.frames[current];
    robot.frames[next] = link;
  }
  if (manualTarget === current) manualTarget = next;
  if (hiddenLinks.delete(current)) hiddenLinks.add(next);
  if (linkOpacity.has(current)) {
    linkOpacity.set(next, linkOpacity.get(current));
    linkOpacity.delete(current);
  }
  collisionEngine?.invalidate();
  rigidClusterByLink = buildRigidClusters(robotDoc);
  commitDocument("重命名");
  buildTree();
  syncVisibility();
  populateMassTargets();
  populateTcpTargets();
  selectLink(next);
}
function applyLinkOpacity(name, opacity, record = true) {
  requestRender();
  if ((scanBusy || loading) && record) return;
  const link = robot?.links?.[name];
  if (!link) return;
  opacity = Math.max(0.1, Math.min(1, opacity));
  linkOpacity.set(name, opacity);
  for (const root of link.children.filter((child) => child.isURDFVisual))
    root.traverse((mesh) => {
      if (!mesh.isMesh) return;
      let state = visualMaterialCopies.get(mesh);
      if (!state) {
        const original = mesh.material,
          copy = Array.isArray(original)
            ? original.map((m) => m.clone())
            : original.clone();
        state = { original, copy };
        visualMaterialCopies.set(mesh, state);
        mesh.material = copy;
      }
      for (const mat of Array.isArray(state.copy) ? state.copy : [state.copy]) {
        mat.transparent = opacity < 1;
        mat.opacity = opacity;
        mat.depthWrite = opacity >= 1;
        mat.needsUpdate = true;
      }
    });
}
function resetLinkOpacity(name, record = true) {
  requestRender();
  if ((scanBusy || loading) && record) return;
  const link = robot?.links?.[name];
  if (!link) return;
  for (const root of link.children.filter((child) => child.isURDFVisual))
    root.traverse((mesh) => {
      const state = visualMaterialCopies.get(mesh);
      if (state) {
        mesh.material = state.original;
        for (const material of Array.isArray(state.copy)
          ? state.copy
          : [state.copy])
          material.dispose();
        visualMaterialCopies.delete(mesh);
      }
    });
  linkOpacity.delete(name);
  if (record) recordHistory("透明度");
}
renderer.domElement.addEventListener(
  "pointerdown",
  (event) => {
    pointerDownPoint = { x: event.clientX, y: event.clientY };
  },
  true,
);
renderer.domElement.addEventListener(
  "pointerup",
  (event) => {
    if (!pointerDownPoint) return;
    const moved = Math.hypot(
      event.clientX - pointerDownPoint.x,
      event.clientY - pointerDownPoint.y,
    );
    pointerDownPoint = null;
    if (moved < 4) selectLinkAtPointer(event);
  },
  true,
);
function syncJointInspector(name, value) {
  requestRender();
  if (selectedJoint !== name) return;
  const range = $("joint-range"),
    number = $("joint-number");
  if (range) range.value = String(value);
  if (number) number.textContent = Number(value).toFixed(3);
}
function setJointAngle(name, value) {
  if (!robot?.joints[name] || scanBusy || loading || !Number.isFinite(value))
    return;
  resolution.motion();
  const joint = robot.joints[name],
    previous = joint.angle;
  const details = jointDetails(name);
  if (!details?.scannable) return;
  if (details.type !== "continuous")
    value = Math.max(details.lower, Math.min(details.upper, value));
  const step = joint.jointType === "prismatic" ? 0.002 : Math.PI / 180;
  const count = Math.max(1, Math.ceil(Math.abs(value - previous) / step));
  if (count > 3600) return toast("单次移动过大，请分步操作");
  let collision = null;
  for (let i = 1; i <= count; i++) {
    joint.setJointValue(previous + ((value - previous) * i) / count);
    robot.updateMatrixWorld(true);
    collision = interferenceEnabled ? findSelfCollision() : null;
    if (collision) break;
  }
  if (collision) {
    joint.setJointValue(previous);
    robot.updateMatrixWorld(true);
    collisionStop = false;
    setStatus(
      `干涉停测：${collision.a} 与 ${collision.b} 碰撞，已回退到安全角度`,
    );
    if (dragControls?.manipulating) dragControls.setGrabbed(false);
    toast("检测到干涉，已回退；可以向其他方向移动");
  } else if (Math.abs(previous - joint.angle) > 1e-5) {
    analysisReports = { joints: "", tcp: "" };
    rangeCandidates.clear();
    $("apply-ranges").classList.add("hidden");
    renderScanResults();
    resetIntegrationFlow();
    setConfigState("已配置");
    recordHistory(`${name} ${joint.angle.toFixed(2)}`);
  }
  savedJointValues[name] = joint.angle;
  syncJointInspector(name, joint.angle);
}
function findSelfCollision() {
  return collisionEngine?.findCollision() || null;
}
function hasCollisionGeometry() {
  return collisionEngine?.hasGeometry() || false;
}
function movableJoints() {
  return [...robotDoc.querySelectorAll(":scope > joint")]
    .map((n) => jointDetails(n.getAttribute("name")))
    .filter(
      (d) =>
        d &&
        !d.node.querySelector("mimic") &&
        d.type !== "fixed" &&
        d.type !== "floating" &&
        d.type !== "planar",
    );
}
function safeAngle(joint, angle) {
  const previous = joint.angle;
  joint.setJointValue(angle);
  robot.updateMatrixWorld(true);
  const collision = interferenceEnabled ? findSelfCollision() : null;
  if (collision) joint.setJointValue(previous);
  robot.updateMatrixWorld(true);
  return !collision;
}
function intervalSummary(values, lower, upper, tolerance) {
  if (!values.length) return "无安全采样点";
  const sorted = [...new Set(values)].sort((a, b) => a - b),
    groups = [];
  let group = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - sorted[i - 1] <= tolerance * 1.6) group.push(sorted[i]);
    else {
      groups.push(group);
      group = [sorted[i]];
    }
  }
  groups.push(group);
  return groups
    .map((g) => `${g[0].toFixed(3)}…${g.at(-1).toFixed(3)}`)
    .join("；");
}
function setScanBusy(value) {
  requestRender();
  scanBusy = value;
  if (!value && !loading) refreshStudio();
  const busy = value || loading;
  document
    .querySelectorAll(
      "#inspector-content input,#inspector-content button,#inspector-content select,#contact-review button,#mass-link-list input,#distribute-mass,#total-mass",
    )
    .forEach((el) => (el.disabled = busy));
  for (const id of [
    "ros-open",
    "interference-toggle",
    "scan-all",
    "scan-tcp",
    "configure-all",
    "load-model",
    "load-folder",
    "source-tab",
    "apply-source",
    "back-to-view",
    "export-urdf",
    "export-pose",
    "refresh-model",
    "sample-model",
    "draft-open",
    "lab-open",
    "open-from-empty",
    "save-project",
    "open-project",
    "tcp-link",
    "apply-ranges",
  ])
    if ($(id)) $(id).disabled = busy;
  $("ros-open").disabled = busy || !robotDoc;
  $("cancel-scan").classList.toggle("hidden", !value);
  $("cancel-scan").disabled = false;
  dragControls.enabled = !busy && !gizmo?.object;
  if (gizmo) gizmo.enabled = !busy;
  if ($("joint-range") && selectedJoint)
    $("joint-range").disabled = busy || !jointDetails(selectedJoint)?.scannable;
  if ($("joint-sweep") && selectedJoint)
    $("joint-sweep").disabled = busy || !jointDetails(selectedJoint)?.scannable;
  document.querySelectorAll("[data-limit]").forEach((check) => {
    const input = document.querySelector(
      `[data-limit-input="${check.dataset.limit}"]`,
    );
    if (input) input.disabled = busy || !check.checked;
  });
  $("viewport").setAttribute("aria-busy", String(busy));
  updateHistoryButtons();
}
function showModelSummary() {
  if (!robotDoc || selectedJoint || selectedLink) return;
  const content = $("inspector-content");
  const info = collisionEngine.getDiagnostics();
  const tip = analysisReports.workspace?.selected;
  const hint = document.createElement("div");
  hint.className = "model-overview";
  const row = document.createElement("div");
  row.textContent = tip
    ? tr("分析末端 · ", "Tool frame · ") + tip
    : tr("点击零件或关节进行配置", "Pick a link or joint to configure");
  const summary = document.createElement("div");
  summary.textContent =
    info.colliderCount +
    tr(" 个碰撞体  /  ", " colliders  /  ") +
    info.pairCount +
    tr(" 对", " pairs");
  const next = document.createElement("button");
  next.type = "button";
  next.className = "button button-small full-width";
  next.textContent = tr(
    "检查补全与 ROS 2 导出 →",
    "Review & export to ROS 2 →",
  );
  next.addEventListener("click", () => $("ros-open").click());
  hint.append(row, summary, next);
  content.replaceChildren(hint);
}
function showContactReview() {
  renderContacts($("contact-review"), analysisReports.workspace, {
    tr,
    busy: loading || scanBusy,
    joints: robot?.joints,
    pick(name) {
      if (loading || scanBusy || !robot?.links[name]) return;
      selectLink(name);
      const row = $("structure-tree").querySelector(".link-row.selected");
      if (row?.hidden) {
        $("part-search").value = "";
        $("part-search").dispatchEvent(new Event("input"));
      }
      if (row) {
        const tree = $("structure-tree");
        tree.scrollTop += row.getBoundingClientRect().top -
          tree.getBoundingClientRect().top - (tree.clientHeight - row.offsetHeight) / 2;
      }
      const panel = $("inspector-content");
      panel.scrollTop = 0;
      panel.scrollIntoView({ block: "nearest" });
      if (hiddenLinks.has(name))
        toast(tr("该零件已隐藏，可在检查器中显示", "Hidden link. Use the inspector to show it."));
    },
  });
}
function renderScanResults() {
  showModelSummary();
  showContactReview();
  $("apply-ranges").classList.toggle("hidden", !rangeCandidates.size);
  const parts = [];
  if (analysisReports.selected)
    parts.push(`选中关节安全范围\n${analysisReports.selected}`);
  if (analysisReports.joints)
    parts.push(`逐关节安全范围\n${analysisReports.joints}`);
  if (analysisReports.tcp)
    parts.push(`末端六维空间包络\n${analysisReports.tcp}`);
  $("scan-results").textContent = parts.join("\n\n");
  $("scan-results-wrap").classList.toggle("hidden", parts.length === 0);
}
async function scanOneJointRange(name) {
  if (scanBusy) return toast("分析正在运行；如需重启请先点停止分析");
  if (!interferenceEnabled) return toast("请先开启干涉停测");
  if (!hasCollisionGeometry()) return toast("模型没有可用的 collision 几何");
  const d = jointDetails(name);
  if (!d?.scannable) return toast("请选择可动关节");
  const scanId = ++analysisGeneration,
    scanRobot = robot,
    start = d.live.angle,
    steps = 120,
    safe = [];
  activeScanId = scanId;
  setScanBusy(true);
  const result = $("joint-scan-result");
  if (result) {
    result.classList.remove("hidden");
    result.textContent = "正在按当前其余关节姿态采样…";
  }
  setStatus(`正在扫描 ${name} 的活动角度范围`);
  try {
    for (let i = 0; i <= steps; i++) {
      if (scanId !== analysisGeneration) return false;
      const value =
        i === steps ? d.upper : d.lower + ((d.upper - d.lower) * i) / steps;
      if (safeAngle(d.live, value)) safe.push(value);
      if (i % 6 === 0) {
        if (result)
          result.textContent = `采样 ${i}/${steps} · 安全点 ${safe.length}`;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    if (scanId !== analysisGeneration) return false;
    const summary =
      (collisionEngine.getDiagnostics().pairCount
        ? ""
        : tr(
            "无可比较的碰撞对，仅显示运动学区间。\n",
            "No collision pairs. Kinematic interval only.\n",
          )) +
      `${name}: ${intervalSummary(safe, d.lower, d.upper, (d.upper - d.lower) / steps)}\n采样 ${steps + 1} 点；相对当前其余关节姿态估算。`;
    analysisReports.selected = summary;
    renderScanResults();
    if (result) result.textContent = summary;
    setStatus(`已完成 ${name} 活动角度扫描`);
    setConfigState("已配置");
    return true;
  } finally {
    if (robot === scanRobot) {
      d.live.setJointValue(start);
      robot.updateMatrixWorld(true);
      syncJointInspector(name, start);
    }
    if (scanId !== analysisGeneration) {
      if (result) result.textContent = "扫描已手动停止，姿态已恢复。";
      setStatus("扫描已手动停止，姿态已恢复");
      setConfigState("已配置");
    }
    if (activeScanId === scanId) {
      activeScanId = 0;
      setScanBusy(false);
    }
  }
}
async function scanAllJointRanges(generation = null, sampleSteps = 120) {
  if (scanBusy || loading) return false;
  if (!interferenceEnabled) return (toast("请先开启干涉停测"), false);
  if (!hasCollisionGeometry())
    return (toast("模型没有可用的 collision 几何"), false);
  const joints = movableJoints().filter((d) => d.scannable);
  if (!joints.length) return (toast("没有可扫描的可动关节"), false);
  const scanId = generation ?? ++analysisGeneration,
    scanRobot = robot,
    restore = joints.map((d) => ({ joint: d.live, value: d.live.angle }));
  activeScanId = scanId;
  setScanBusy(true);
  const results = [],
    ranges = [],
    candidates = new Map(),
    steps = sampleSteps;
  try {
    for (let ji = 0; ji < joints.length; ji++) {
      const d = joints[ji],
        safe = [];
      setStatus(
        `逐关节扫描 ${ji + 1}/${joints.length}：${d.node.getAttribute("name")}`,
      );
      for (let i = 0; i <= steps; i++) {
        if (scanId !== analysisGeneration) return false;
        const value =
          i === steps ? d.upper : d.lower + ((d.upper - d.lower) * i) / steps;
        if (safeAngle(d.live, value)) safe.push(value);
        if (i % 8 === 0) {
          $("analysis-progress").textContent =
            `${ji + 1}/${joints.length} · ${i}/${steps}`;
          $("scan-all").textContent =
            `扫描 ${ji + 1}/${joints.length} · ${Math.round((i / steps) * 100)}%`;
          await new Promise((r) => setTimeout(r, 0));
        }
      }
      if (scanId !== analysisGeneration) return false;
      const groups = [];
      for (const value of safe) {
        const last = groups.at(-1);
        if (!last || value - last.at(-1) > ((d.upper - d.lower) / steps) * 1.6)
          groups.push([value]);
        else last.push(value);
      }
      const original = restore[ji].value;
      const group =
        safeAngle(d.live, original) &&
        groups.find(
          (values) =>
            values[0] - 1e-8 <= original && values.at(-1) + 1e-8 >= original,
        );
      if (
        group &&
        group.length > 1 &&
        d.type !== "continuous" &&
        collisionEngine.getDiagnostics().pairCount > 0
      )
        candidates.set(d.node.getAttribute("name"), {
          lower: Math.max(d.lower, group[0]),
          upper: Math.min(d.upper, group.at(-1)),
          current: original,
          step: (d.upper - d.lower) / steps,
        });
      ranges.push({
        name: d.node.getAttribute("name"),
        unit: d.type === "prismatic" ? "m" : "rad",
        current: original,
        steps,
        sampled: [d.lower, d.upper],
        intervals: groups.map((g) => [g[0], g.at(-1)]),
        applied: null,
      });
      results.push(
        `${d.node.getAttribute("name")} (${d.type}): ${groups.length ? groups.map((g) => `${g[0].toFixed(3)}…${g.at(-1).toFixed(3)}`).join(" ; ") : "无安全采样点"}${group ? " · 包含载入姿态" : " · 未找到包含载入姿态的安全区"}`,
      );
      d.live.setJointValue(original);
      robot.updateMatrixWorld(true);
    }
    rangeCandidates = candidates;
    analysisReports.ranges = ranges;
    if (!generation && !collisionEngine.getDiagnostics().pairCount)
      results.push(
        tr(
          "无可比较的碰撞对。仅显示运动学区间。",
          "No comparable collision pairs. Kinematic intervals only.",
        ),
      );
    analysisReports.joints = `${results.join("\n")}\n\n每关节 ${steps} 步；其他关节固定于当前姿态。仅“应用候选关节范围”写入每个包含起始姿态的连续安全区。`;
    renderScanResults();
    $("apply-ranges").classList.toggle("hidden", !candidates.size);
    setStatus("逐关节安全范围扫描完成；请检查候选区间");
    if (!generation) setConfigState("已配置");
    return true;
  } finally {
    if (robot === scanRobot) {
      for (const item of restore) item.joint.setJointValue(item.value);
      robot.updateMatrixWorld(true);
    }
    if (scanId !== analysisGeneration) {
      rangeCandidates.clear();
      renderScanResults();
      setStatus("扫描已手动停止，姿态已恢复");
      setConfigState("已配置");
    }
    $("scan-all").textContent = "扫描全部安全范围";
    $("analysis-progress").textContent = "";
    if (activeScanId === scanId) {
      activeScanId = 0;
      setScanBusy(false);
    }
  }
}
function halton(index, base) {
  let f = 1,
    r = 0;
  while (index > 0) {
    f /= base;
    r += f * (index % base);
    index = Math.floor(index / base);
  }
  return r;
}
function proposedLimits(d) {
  const candidate = rangeCandidates.get(d.node.getAttribute("name"));
  if (!candidate || d.type === "continuous") return null;
  return scanCandidate({
    lower: {
      value: candidate.lower,
      blocked: candidate.lower > d.lower + 1e-10,
    },
    upper: {
      value: candidate.upper,
      blocked: candidate.upper < d.upper - 1e-10,
    },
    current: candidate.current,
    step: candidate.step,
  });
}
async function scanTcpWorkspace(generation = null, sampleCount = 1024) {
  if (scanBusy || loading) return false;
  if (!interferenceEnabled) return (toast("请先开启干涉停测"), false);
  if (!hasCollisionGeometry())
    return (toast("模型没有可用的 collision 几何"), false);
  const joints = movableJoints().filter((d) => d.scannable);
  if (!joints.length) return (toast("没有可扫描的可动关节"), false);
  const linkName = $("tcp-link").value,
    tool = robot.links[linkName];
  if (!tool) return (toast("请选择末端 Link"), false);
  const restore = joints.map((d) => ({ joint: d.live, value: d.live.angle })),
    primes = sampleBases(joints.length),
    limits = joints.map((d) => (generation && proposedLimits(d)) || d),
    contacts = new Map(),
    targets = [...new Set([linkName, ...motionTips()])].map((name) => ({
      name,
      link: robot.links[name],
      spans: Array.from({ length: 6 }, () => [Infinity, -Infinity]),
    })),
    position = new Vector3(),
    orientation = new Quaternion(),
    angles = new Euler();

  const scanId = generation ?? ++analysisGeneration,
    scanRobot = robot;
  activeScanId = scanId;
  setScanBusy(true);
  let safeCount = 0,
    collisionCount = 0;
  try {
    let inWorker=false;
    try {
      scanTask=startScan(scanInput(robot,robotDoc,joints,limits,targets.map(t=>t.name),sampleCount),i=>{
        $("analysis-progress").textContent=i+"/"+sampleCount;
        setStatus(tr("末端六维空间采样","Workspace samples")+" · "+i+"/"+sampleCount);
      });
      if (!generation) $("save-project").disabled=false;
      requestRender();
      const result=await scanTask.done;
      if(!result||scanId!==analysisGeneration)return false;
      const diagnostics=collisionEngine.getDiagnostics();
      if(result.pairs!==diagnostics.pairCount||result.colliders!==diagnostics.colliderCount)
        throw Error("Worker collider mismatch");
      safeCount=result.safeCount;
      collisionCount=sampleCount-safeCount;
      result.contacts.forEach((c,i)=>contacts.set(i,c));
      result.targets.forEach(({spans},i)=>targets[i].spans=spans);
      inWorker=true;
    } catch(error) {
      console.warn("Analysis worker unavailable, using cooperative sampling",error.message);
    } finally {
      scanTask=null;
      $("save-project").disabled=true;
    }
    if(!inWorker) for (let i = 1; i <= sampleCount; i++) {
      if (scanId !== analysisGeneration) return false;
      joints.forEach((d, j) =>
        d.live.setJointValue(
          limits[j].lower +
            halton(i, primes[j]) * (limits[j].upper - limits[j].lower),
        ),
      );
      robot.updateMatrixWorld(true);
      const contact = findSelfCollision();
      if (contact) {
        collisionCount++;
        const key = JSON.stringify([
          contact.linkA,
          contact.linkB,
          contact.type,
        ]);
        if (!contacts.has(key))
          contacts.set(key, {
            linkA: contact.linkA,
            linkB: contact.linkB,
            type: contact.type,
            count: 0,
            firstSample: i,
            pose: jointSnapshot(),
          });
        contacts.get(key).count++;
      } else {
        safeCount++;
        for (const { link, spans } of targets) {
          link.getWorldPosition(position);
          link.getWorldQuaternion(orientation);
          angles.setFromQuaternion(orientation, "ZYX");
          [
            position.x,
            position.y,
            position.z,
            angles.x,
            angles.y,
            angles.z,
          ].forEach((v, k) => {
            spans[k][0] = Math.min(spans[k][0], v);
            spans[k][1] = Math.max(spans[k][1], v);
          });
        }
      }
      if (i % 16 === 0) {
        $("analysis-progress").textContent = `${i}/${sampleCount}`;
        setStatus(`末端六维空间采样：${i}/${sampleCount}`);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    if (scanId !== analysisGeneration) return false;
    const names = ["X", "Y", "Z", "Roll", "Pitch", "Yaw"],
      units = ["m", "m", "m", "rad", "rad", "rad"];
    analysisReports.workspace = {
      engine:inWorker?"worker":"cooperative",
      selected: linkName,
      sampleCount,
      safeCount,
      collisionCount,
      firstContacts: [...contacts.values()].sort((a, b) => b.count - a.count),
      comparisonPairs: collisionEngine.getDiagnostics().pairCount,
      frame: "world",
      positionUnit: "m",
      orientationUnit: "rad",
      order: "ZYX",
      bounds: Object.fromEntries(
        targets.map(({ name, spans }) => [
          name,
          safeCount
            ? Object.fromEntries(names.map((k, i) => [k, spans[i]]))
            : null,
        ]),
      ),
    };
    const vals = targets[0].spans;
    const summary = safeCount
      ? names
          .map(
            (n, i) =>
              `${n}: ${vals[i][0].toFixed(3)} … ${vals[i][1].toFixed(3)} ${units[i]}`,
          )
          .join("\n")
      : "没有采到无干涉姿态";
    analysisReports.tcp = `末端 Link: ${linkName}\n无干涉采样: ${safeCount}/${sampleCount} · 干涉采样: ${collisionCount}/${sampleCount}\n${summary}\n\n低差异关节空间采样包络；不表示包络内每个目标都可达。`;
    for (const c of analysisReports.workspace.firstContacts.slice(0, 8)) {
      analysisReports.tcp +=
        "\n" +
        tr("首个干涉对 ", "First contact ") +
        c.linkA +
        " ↔ " +
        c.linkB +
        " · " +
        c.count +
        " ×";
    }
    if (targets.length > 1)
      analysisReports.tcp +=
        "\n" +
        tr("报告中的末端数量 ", "Targets in JSON report ") +
        targets.length;
    if (!analysisReports.workspace.comparisonPairs)
      analysisReports.tcp +=
        "\n" +
        tr(
          "无碰撞对，仅为运动学包络。",
          "No collision pairs. Kinematic envelope only.",
        );
    renderScanResults();
    if (!generation) resetIntegrationFlow();
    setStatus("末端 XYZ + Roll/Pitch/Yaw 采样完成");
    return true;
  } finally {
    if (robot === scanRobot) {
      for (const item of restore) item.joint.setJointValue(item.value);
      robot.updateMatrixWorld(true);
    }
    if (scanId !== analysisGeneration) {
      setStatus("扫描已手动停止，姿态已恢复");
      setConfigState("已配置");
    }
    if (generation && scanId !== analysisGeneration) {
      rangeCandidates.clear();
      renderScanResults();
    }
    $("scan-tcp").textContent = "扫描末端 XYZ + 姿态";
    $("analysis-progress").textContent = "";
    if (activeScanId === scanId) {
      activeScanId = 0;
      setScanBusy(false);
    }
  }
}
async function autoConfigureRobot() {
  if (!robot || loading) return;
  if (scanBusy) return toast("分析正在运行；如需重启请先点停止分析");
  if ($("source-editor").value !== robotXml)
    return toast(tr("请先应用源码修改", "Apply source edits first"));
  flushHistory();
  resetIntegrationFlow();
  analysisReports = { joints: "", tcp: "" };
  rangeCandidates.clear();
  renderScanResults();
  setConfigState("自动配置中");
  const unscannable = movableJoints().filter((d) => !d.scannable);
  if (
    !interferenceEnabled ||
    !hasCollisionGeometry() ||
    !movableJoints().some((d) => d.scannable)
  ) {
    const reason = !interferenceEnabled
      ? tr("请先开启干涉停测", "Enable collision stop first")
      : !hasCollisionGeometry()
        ? tr(
            "缺碰撞几何，可在 ROS 2 / AI 中补齐",
            "Missing collision geometry. Use ROS 2 / AI.",
          )
        : tr(
            "没有可独立扫描的活动范围，请检查关节类型和限位",
            "No independent ranges to scan. Check joint types and bounds.",
          );
    setStatus(tr("结构检查完成 · ", "Structure checked · ") + reason);
    setConfigState("已配置");
    showIntegrationReceipt(
      0,
      Object.keys(robot.joints).length,
      updateValidation(),
    );
    return;
  }
  const id = ++analysisGeneration;
  setStatus("自动扫描各关节的碰撞安全区");
  try {
    if (!(await scanAllJointRanges(id, 32)) || id !== analysisGeneration)
      return;
    setStatus("自动扫描已完成；正在估算选定末端的六维空间");
    if (!(await scanTcpWorkspace(id, 128)) || id !== analysisGeneration) return;
    const applied = [];
    for (const name of rangeCandidates.keys()) {
      const d = jointDetails(name);
      if (!d) continue;
      const node = d.node;
      const result = proposedLimits(d);
      if (!result) continue;
      const { lower, upper } = result;
      if (
        Math.abs(lower - d.lower) < 1e-10 &&
        Math.abs(upper - d.upper) < 1e-10
      )
        continue;
      let limit = node.querySelector(":scope > limit");
      if (!limit) {
        limit = robotDoc.createElement("limit");
        node.append(limit);
      }
      limit.setAttribute("lower", String(lower));
      limit.setAttribute("upper", String(upper));
      if (d.live.limit) {
        d.live.limit.lower = lower;
        d.live.limit.upper = upper;
      }
      analysisReports.ranges.find((r) => r.name === name).applied = [
        lower,
        upper,
      ];
      applied.push(`${name} [${lower.toFixed(3)}, ${upper.toFixed(3)}]`);
    }
    const completedAnalysis = { ...analysisReports };
    if (applied.length) commitDocument("自动配置安全范围");
    rangeCandidates.clear();
    analysisReports = completedAnalysis;
    const skipped = Object.keys(robot.joints).length - applied.length;
    analysisReports.joints += `\n\n已应用候选范围：${applied.length}；未自动改写：${skipped}。安全区按当前其余关节姿态采样，未覆盖所有姿态组合，请复核。`;
    if (unscannable.length)
      analysisReports.joints +=
        "\n" +
        tr("跳过缺失或锁定的限位：", "Skipped missing or locked bounds: ") +
        unscannable.map((d) => d.node.getAttribute("name")).join(", ");
    if (!collisionEngine.getDiagnostics().pairCount)
      analysisReports.joints +=
        "\n" +
        tr(
          "无可比较的碰撞对，未自动改写。",
          "No comparable collision pairs. Limits unchanged.",
        );
    renderScanResults();
    if (selectedJoint) selectJoint(selectedJoint);
    setStatus(
      `自动扫描完成：应用 ${applied.length} 个候选关节范围；请复核 URDF`,
    );
    setConfigState(
      collisionEngine.getDiagnostics().pairCount ? "已自动配置" : "已配置",
    );
    const finalValidation = updateValidation();
    showIntegrationReceipt(
      applied.length,
      skipped,
      finalValidation || { errors: [], warnings: [], links: 0, joints: 0 },
    );
  } catch (error) {
    resetIntegrationFlow();
    setStatus(`自动配置失败：${error.message}`);
    setConfigState("未配置");
  }
}
function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function openInfo(kind) {
  currentInfoKind = kind;
  const isHelp = kind === "help";
  $("info-kicker").textContent = isHelp
    ? "VEKIRO / QUICK GUIDE"
    : "VEKIRO / ABOUT";
  $("info-title").textContent = isHelp
    ? language === "en"
      ? "Help"
      : "操作帮助"
    : language === "en"
      ? "About the Workbench"
      : "关于工作台";
  $("info-content").innerHTML = isHelp
    ? language === "en"
      ? `<p>Open a URDF file, or choose a folder containing the URDF and its mesh assets. The workbench can also load the included Unitree Go2 model. Imported files stay in this browser session.</p><ol><li><strong>Inspect the model.</strong> The left tree lists each Link and Joint. Click a Link in the tree or viewport to select it. Use its eye button to hide or show only that part.</li><li><strong>Configure a joint.</strong> Click a movable Joint in the tree, then use its slider or drag the robot in the viewport. Each URDF revolute joint has one rotation axis; the colored XYZ marker shows the selected joint frame. Multi-axis motion comes from a chain of joints.</li><li><strong>Check collision behavior.</strong> Collision geometry is read from each Link's URDF collision elements. Connected and fixed rigid parts are excluded as intended assemblies. With Collision Stop enabled, an intersecting pose is rejected, the last safe angle is restored, and the event appears in the expandable error log.</li><li><strong>Read automatic analysis.</strong> Scan Joint Safety Ranges samples each movable joint across its URDF limits while holding the other joints at their current pose. Scan End-Effector XYZ + Orientation samples joint-space poses and reports X, Y, Z, Roll, Pitch, and Yaw envelopes.</li><li><strong>Review or undo changes.</strong> Ctrl+Z undoes and Ctrl+Y redoes. The bottom configuration steps are snapshots; click a step to restore that pose. The start marker is the model's loaded pose.</li><li><strong>Edit source.</strong> Open URDF Source, edit the XML, then choose Apply &amp; Preview. Back to 3D View returns to the viewport while keeping unapplied edits in the editor.</li><li><strong>Export.</strong> Export Model downloads the URDF. Export Current Pose JSON saves joint values separately, because URDF does not store the current pose.</li><li><strong>Personalize the workspace.</strong> Use the top-right controls to switch light/dark theme and Chinese/English. About lists the TechABJ creator credit and model licenses. T1 is the first product generation.</li></ol><p class="dialog-note">Safety ranges and the six-axis workspace are discrete estimates. They do not prove collision-free motion between samples or inverse-kinematics reachability for every target pose.</p>`
      : `<p>打开 URDF 文件，或选择同时包含 URDF 与网格资源的文件夹。也可以载入内置的宇树 Go2 描述。导入的文件只在当前浏览器会话中处理。</p><ol><li><strong>查看模型。</strong>左侧结构树列出 Link 和 Joint。点击树中的 Link 或三维模型上的零件即可选中；用对应的小眼睛只隐藏或显示这个零件。</li><li><strong>配置关节。</strong>点击结构树中的可动 Joint，再拖动滑块或在视口中拖动机器人。URDF 的每个转动关节只有一条旋转轴；彩色 XYZ 标记显示选中关节坐标系。多轴运动由多个关节串联完成。</li><li><strong>检查干涉。</strong>碰撞几何从每个 Link 的 URDF collision 元素读取。直接相连的零件和固定连接形成的刚性组件会作为装配整体排除。开启“干涉停测”后，发生相交的姿态会被拒绝并恢复到上个安全角度，事件会记录在可展开的错误日志中。</li><li><strong>理解扫描结果。</strong>“扫描全部安全范围”在当前其他关节姿态不变的条件下，逐个扫描每个可动关节的 URDF 限位。“扫描末端 XYZ + 姿态”对关节空间姿态采样，给出 X、Y、Z、Roll、Pitch、Yaw 六个方向的包络。</li><li><strong>复查或撤销。</strong>Ctrl+Z 撤销，Ctrl+Y 重做。底部配置步骤是姿态快照；点击某一步可恢复该状态。起点代表模型载入时的姿态。</li><li><strong>编辑源码。</strong>打开“URDF 源码”后修改 XML，再点“应用并预览”。“返回三维视图”会回到视口，同时保留尚未应用的源码修改。</li><li><strong>导出。</strong>“导出模型”下载 URDF；“导出当前姿态 JSON”单独保存关节角度，因为 URDF 文件本身不保存当前姿态。</li><li><strong>调整界面。</strong>右上角可切换浅色/深色主题和中/英文。关于页面介绍 TechABJ 创作者署名与模型许可。T1 是第一代产品版本。</li></ol><p class="dialog-note">关节安全范围和六维空间是离散采样估算，不代表采样点之间一定无干涉，也不证明任意目标姿态都能通过逆运动学达到。</p>`
    : language === "en"
      ? '<p><strong>Vekiro Robotics Workbench</strong> is a local tool for configuring, viewing, and checking robot descriptions, created by 理工阿白菌.</p><p>Creator / Bilibili: <strong>理工阿白菌</strong> (TechABJ)</p><p>Copyright © 2026 TechABJ. Project code: MIT License. The built-in Unitree Go2 model has its own license and source notice in the model directory.</p><p class="dialog-note">Offline by default. AI requests can include model parameters after confirmation.</p>'
      : '<p><strong>Vekiro 维刻机器人工作台</strong> 由理工阿白菌制作，提供本地机器人描述配置、可视化和安全范围检查。</p><p>作者 / Bilibili：<strong>理工阿白菌</strong>（TechABJ）</p><p>版权所有 © 2026 TechABJ。项目代码使用 MIT License。内置 Unitree Go2 模型及其独立许可与来源见模型目录说明。</p><p class="dialog-note">默认本地运行。确认发送 AI 请求时可附带模型参数。</p>';
  if (isHelp)
    $("info-content").insertAdjacentHTML(
      "afterbegin",
      language === "en"
        ? '<section class="help-callout"><h3>Automatic setup and status</h3><p>Model import starts automatic analysis when collision meshes are available. You can also start it with <strong>Auto-configure URDF</strong>. The header shows Not configured, Configured, Auto-configuring, or Auto-configured. Stop Analysis cancels the active discrete scan and restores the joint pose from before that scan. Individual joint scans are available by selecting a Link, then choosing one of its related joints on the right.</p><h3>Part and joint settings</h3><p>Select a Link to rename it in the URDF, restore its imported name, adjust visual opacity, or restore full opacity. Select a Joint to edit its XYZ axis, optional velocity and effort limits, or scan its safe angular intervals against collision geometry. An unchecked/blank URDF limit remains unspecified.</p><h3>Mass allocation</h3><p>Expand Total Mass Allocation, enter a total in kg, and check the visual mesh Links to include. The total is split by closed-mesh volume and written into each Link inertial mass. If inertial tensors are missing, the tool estimates them from each visual bounding box; review these values for engineering use.</p></section>'
        : '<section class="help-callout"><h3>自动配置与状态</h3><p>载入模型后会自动检测；模型有碰撞网格时会扫描可动关节安全角度和末端六维空间。也可以点击<strong>一键配置 URDF</strong>重新运行。顶部状态显示“未配置、已配置、自动配置中、已自动配置”。“停止分析”会取消当前离散扫描，并恢复该次扫描开始前的关节姿态。要单独扫描某个关节，先选左侧 Link，再点右侧关联关节的扫描按钮。</p><h3>零件与关节设置</h3><p>选择 Link 后可修改 URDF 名称并恢复导入时名称，调节视觉透明度并恢复不透明。选择 Joint 后可编辑 XYZ 轴向、可选的速度与 effort 上限，或按碰撞几何扫描安全角度。未勾选或留空的 URDF 限制保持不设置。</p><h3>质量分配</h3><p>展开“总质量分配”，输入 kg 总质量，并勾选要参与分配的视觉网格 Link。工具按封闭网格体积分配总质量，并写入各 Link 的 inertial mass。缺少惯量张量时会用视觉网格包围盒估算；工程使用前请复核这些数值。</p></section>',
    );
  if (isHelp) {
    const contacts = document.createElement("section");
    contacts.className = "help-callout";
    contacts.innerHTML = tr(
      "<h3>定位组合干涉</h3><p>多个关节同时运动时仍可能碰撞。展开右侧安全范围结果里的「组合干涉」，点击任一零件名即可定位。高亮显示该零件在当前姿态的位置，隐藏的零件仍保持隐藏。每个冲突样本只统计最先检测到的一对。展开样本可查看各关节读数，工作台不会把模型切到碰撞姿态。</p>",
      "<h3>Review combined motion</h3><p>Joints within their individual limits can still collide. Open Combined contacts in the scan results. Select either link to locate it at the current pose. Hidden parts stay hidden. Only the first contact per sample is counted. Expand a sample for joint readings without moving the robot into that pose.</p>",
    );
    $("info-content").append(contacts);
    const guide = document.createElement("section");
    guide.className = "help-callout";
    guide.innerHTML =
      language === "en"
        ? "<h3>ROS, simulation, and training handoff</h3><p>After Auto-configure URDF finishes, review the configuration receipt in the right panel and read every model warning. Confirm the result to choose monocular, stereo/depth, RGB-D, ultrasonic/sonar, or LiDAR plans. Enter target ROS and Gazebo versions or leave them blank so the generated prompt requests an official compatibility check. The guide can prepare ROS, Gazebo, PyTorch, and optional reinforcement-learning prompts, then download a Markdown implementation plan. It does not install packages, invent missing sensors or calibration, run Gazebo, or train a model.</p><h3>Small screens</h3><p>Below 850 px, the structure tree, viewport, and inspector stack vertically. Scroll the page to reach every control; scan, theme, and language actions remain available.</p>"
        : "<h3>ROS、仿真与训练交接</h3><p>一键配置 URDF 完成后，在右侧检查配置回执并阅读所有模型提示。确认结果后可选择单目、双目/深度、RGB-D、超声/声呐或 LiDAR 方案。填写 ROS 与 Gazebo 目标版本，或留空让生成的提示词先核对官方兼容性。指南可生成 ROS、Gazebo、PyTorch 和可选强化学习提示词，并下载 Markdown 实施计划。它不会安装软件包、臆造缺失的传感器/标定、启动 Gazebo 或训练模型。</p><h3>小屏幕操作</h3><p>视窗宽度小于 850 像素时，结构树、三维视图和检查器会纵向排列。上下滚动即可访问所有控件；扫描、主题和语言操作都会保留。</p>";
    $("info-content").append(guide);
  }
  if (isHelp) {
    const section = document.createElement("section");
    section.className = "help-callout";
    section.innerHTML = tr(
      "<h3>ROS 2 / AI</h3><p>点击顶部 ROS 2 / AI，检查根坐标系、碰撞对与缺失项。勾选需要的补全项目，按规格书输入速度与扭矩或推力，预览差异后应用并重扫。可用 Ctrl+Z 撤销。下载 ZIP 解压到 ROS 2 工作空间的 src 目录，按包内 README 构建并打开 RViz。只做模型预览。</p><p>展开 AI 助手，复制提示词或生成表单 JSON。修改后先检查并预览。版本不匹配请重新获取模型。复制到第三方前检查模型名、参数和报告。</p>",
      "<h3>ROS 2 / AI</h3><p>Review the root frame, collision pairs and blockers. Choose repairs and supply rated limits, preview changes, then apply and rescan. Undo with Ctrl+Z. Extract the ZIP under src in a ROS 2 workspace and follow the package README for RViz preview.</p><p>Expand AI assistant to copy a prompt or create a JSON template. Check and preview edits. Refresh stale revisions. Review names, parameters and reports before sharing with a third party.</p>",
    );
    $("info-content").prepend(section);
  }
  if (!isHelp) {
    const logo = document.createElement("img");
    logo.className = "about-logo";
    logo.src = "/brand/vekiro.png";
    logo.width = 2172;
    logo.height = 724;
    logo.alt = document.title;
    const links = document.createElement("nav");
    links.className = "about-links";
    links.setAttribute("aria-label", tr("项目链接", "Project links"));
    for (const [text, path] of [
      ["GitHub", ""],
      [tr("下载与更新", "Releases"), "/releases/latest"],
      [tr("使用说明", "User guide"), "#readme"],
    ]) {
      const link = document.createElement("a");
      link.href = homepage + path;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = text + " ↗";
      links.append(link);
    }
    $("info-kicker").textContent = "VEKIRO / v" + version;
    $("info-content").prepend(logo);
    $("info-content").append(links);
  }
  $("info-dialog").showModal();
}
function exportUrdf() {
  if (!robotDoc) return toast("请先导入 URDF");
  const text = new XMLSerializer().serializeToString(robotDoc);
  download(
    `${(robotDoc.documentElement.getAttribute("name") || "robot").replace(/[^\w.-]+/g, "_")}.urdf`,
    text,
    "application/xml",
  );
  toast("URDF 已导出");
}
function exportPose() {
  if (!robot) return toast("请先导入 URDF");
  const joints = {};
  for (const [name, j] of Object.entries(robot.joints || {})) {
    if (j.jointType !== "fixed") joints[name] = Array.from(j.jointValue || []);
  }
  download(
    "robot-pose.json",
    JSON.stringify(
      {
        robot: robotDoc.documentElement.getAttribute("name") || currentName,
        joints,
      },
      null,
      2,
    ),
    "application/json",
  );
  toast("姿态 JSON 已导出");
}

function tr(zh, en) {
  return language === "en" ? en : zh;
}
function resetIntegrationFlow() {
  integrationGuide = "";
  integrationPrompt = "";
  integrationSummary = null;
  $("integration-card")?.classList.add("hidden");
  $("integration-options")?.classList.add("hidden");
  $("integration-output")?.classList.add("hidden");
  $("integration-receipt")?.replaceChildren();
  if ($("integration-status"))
    $("integration-status").textContent = tr(
      "等待自动配置完成",
      "Waiting for automatic configuration",
    );
  if ($("integration-badge")) {
    $("integration-badge").textContent = tr("待确认", "Awaiting review");
    $("integration-badge").classList.remove("success");
  }
  if ($("confirm-integration")) {
    $("confirm-integration").disabled = false;
    $("confirm-integration").classList.remove("hidden");
  }
  if ($("integration-preview")) $("integration-preview").value = "";
}
function showIntegrationReceipt(appliedCount, skippedCount, validation) {
  const card = $("integration-card"),
    receipt = $("integration-receipt"),
    movable = movableJoints(),
    workspace = analysisReports.workspace,
    workspaceCounts = workspace?.comparisonPairs
      ? [workspace.safeCount, workspace.sampleCount]
      : null;
  integrationSummary = { appliedCount, skippedCount };
  receipt.replaceChildren();
  const rows = [
    tr(
      `模型：${robotDoc.documentElement.getAttribute("name") || currentName}`,
      `Robot: ${robotDoc.documentElement.getAttribute("name") || currentName}`,
    ),
    tr(
      `${validation.links} 个 Link · ${validation.joints} 个 Joint · ${movable.length} 个可动关节`,
      `${validation.links} Links · ${validation.joints} Joints · ${movable.length} movable`,
    ),
    tr(
      `已自动写入 ${appliedCount} 个候选关节范围；${skippedCount} 个未改写`,
      `${appliedCount} candidate joint ranges applied; ${skippedCount} left unchanged`,
    ),
    validation.errors.length || validation.warnings.length
      ? tr(
          `结构检查：${validation.errors.length} 个错误，${validation.warnings.length} 条提示`,
          `Structure check: ${validation.errors.length} errors, ${validation.warnings.length} warnings`,
        )
      : tr("结构检查通过", "Structure check passed"),
    tr(
      `六维姿态无干涉采样：${workspaceCounts ? `${workspaceCounts[0]} / ${workspaceCounts[1]}` : "未采样"}`,
      `Collision-free six-DoF samples: ${workspaceCounts ? `${workspaceCounts[0]} / ${workspaceCounts[1]}` : "not sampled"}`,
    ),
  ];
  if (workspace?.firstContacts?.length) {
    const c = workspace.firstContacts[0];
    rows.push(
      tr("组合干涉 · ", "Combined pose contact · ") +
        c.linkA +
        " ↔ " +
        c.linkB +
        tr("，可在安全范围结果查看", " · see scan results"),
    );
  }
  for (const text of rows) {
    const item = document.createElement("li");
    item.textContent = text;
    receipt.append(item);
  }
  $("integration-status").textContent = tr(
    "自动配置已完成。请先查看上方范围报告和模型提示，再确认进入 ROS / 仿真方案。",
    "Automatic configuration is complete. Review the safety report and model notes, then confirm to continue to ROS and simulation planning.",
  );
  $("integration-note").textContent = validation.errors.length
    ? tr(
        "发现结构错误：请先修复并重新检查模型，再继续生成集成方案。",
        "Structure errors were found. Fix and revalidate the model before generating an integration plan.",
      )
    : tr(
        "范围来自离散采样，只代表当前其余关节姿态附近的估算；不能替代真实硬件安全验证。传感器是待集成方案，不代表 URDF 已含有对应硬件。",
        "Ranges are discrete estimates around the current pose of the other joints; they do not replace hardware safety validation. Sensor choices are integration plans and do not imply that hardware already exists in the URDF.",
      );
  $("confirm-integration").disabled = validation.errors.length > 0;
  $("integration-badge").textContent = validation.errors.length
    ? tr("需修复", "Fix required")
    : tr("待确认", "Review required");
  card.classList.remove("hidden");
}
function selectedIntegrationSensors() {
  const camera = $("integration-vision-mode").value;
  const sensors = camera === "none" ? [] : [camera];
  if ($("integration-sonar").checked) sensors.push("sonar");
  if ($("integration-lidar").checked) sensors.push("lidar");
  return sensors;
}
function makeIntegrationOptions() {
  const joints = [...robotDoc.querySelectorAll(":scope > joint")]
    .filter(
      (node) =>
        !["fixed", "floating", "planar"].includes(node.getAttribute("type")) &&
        !node.querySelector(":scope > mimic"),
    )
    .map((node) => {
      const limit = node.querySelector(":scope > limit");
      return {
        name: node.getAttribute("name"),
        type: node.getAttribute("type"),
        parent: node.querySelector(":scope > parent")?.getAttribute("link"),
        child: node.querySelector(":scope > child")?.getAttribute("link"),
        lower: limit?.getAttribute("lower"),
        upper: limit?.getAttribute("upper"),
      };
    });
  const validation = updateValidation();
  return {
    language,
    robotName: robotDoc.documentElement.getAttribute("name") || currentName,
    sourceName: currentName,
    linkCount: validation.links,
    jointCount: validation.joints,
    appliedJointCount: integrationSummary?.appliedCount || 0,
    skippedJointCount: integrationSummary?.skippedCount ?? joints.length,
    warnings: [...validation.errors, ...validation.warnings],
    workspace: analysisReports.workspace,
    joints,
    rosTarget:
      $("integration-ros-target").value.trim() ||
      tr(
        "未指定；请先核实目标系统",
        "Unspecified; verify the target system first",
      ),
    gazeboTarget:
      $("integration-gazebo-target").value.trim() ||
      tr(
        "未指定；请先核实 ROS 兼容性",
        "Unspecified; verify ROS compatibility first",
      ),
    sensors: selectedIntegrationSensors(),
    enablePytorch: $("integration-pytorch").checked,
    enableRl: $("integration-rl").checked,
  };
}
function detachGizmo() {
  requestRender();
  gizmo?.detach();
  gizmoProxy?.removeFromParent();
  gizmoJoint = null;
  if (dragControls) dragControls.enabled = !scanBusy && !loading;
}
function ensureGizmo() {
  if (gizmo) return;
  gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.addEventListener("change", requestRender);
  gizmo.setSpace("local");
  gizmo.setSize(0.85);
  scene.add(gizmo.getHelper());
  gizmoProxy = new Object3D();
  gizmo.addEventListener("dragging-changed", (event) => {
    controls.enabled = !event.value;
    dragControls.enabled = false;
    if (!event.value) recordHistory("三轴原点编辑");
  });
  gizmo.addEventListener("objectChange", () => {
    if (!gizmoJoint || !gizmo.dragging) return;
    resolution.motion();
    const rpy = new Euler().setFromQuaternion(gizmoProxy.quaternion, "ZYX");
    applyJointOrigin(gizmoJoint, gizmoProxy.position.toArray(), [
      rpy.x,
      rpy.y,
      rpy.z,
    ]);
  });
}
function attachGizmo(name, mode) {
  if (scanBusy || loading) return;
  ensureGizmo();
  detachGizmo();
  const d = jointDetails(name);
  if (!d) return;
  gizmoJoint = name;
  d.live.parent.add(gizmoProxy);
  const origin = d.node.querySelector(":scope > origin");
  gizmoProxy.position.fromArray(split3(origin?.getAttribute("xyz")));
  gizmoProxy.quaternion.setFromEuler(
    new Euler(...split3(origin?.getAttribute("rpy")), "ZYX"),
  );
  gizmo.attach(gizmoProxy);
  gizmo.setMode(mode);
  dragControls.enabled = false;
  setStatus(
    tr(
      "拖动红 / 绿 / 蓝轴，编辑关节原点；双击空白退出。",
      "Drag red / green / blue axes to edit the joint origin; double-click to exit.",
    ),
  );
}
function addOriginEditor(name) {
  const d = jointDetails(name);
  if (!d) return;
  const origin = d.node.querySelector(":scope > origin"),
    xyz = split3(origin?.getAttribute("xyz")),
    rpy = split3(origin?.getAttribute("rpy"));
  const card = document.createElement("section");
  card.className = "origin-editor";
  const field = (value, index, kind) =>
    `<label>${kind === "xyz" ? ["X", "Y", "Z"][index] : ["Roll", "Pitch", "Yaw"][index]}<input class="number-field" data-origin="${kind}" data-index="${index}" type="number" step="0.01" value="${value.toFixed(4)}"></label>`;
  card.innerHTML = `<div class="field-label">${tr("关节原点 · 三轴编辑", "Joint origin · 3-axis editing")}</div><div class="property-card"><div class="property-sub" data-no-translate>${escapeHtml(name)}</div><div class="axis-presets"><button id="origin-translate" class="button button-small">${tr("平移 XYZ", "Move XYZ")}</button><button id="origin-rotate" class="button button-small">${tr("旋转 XYZ", "Rotate XYZ")}</button><button id="origin-done" class="button button-small">${tr("完成", "Done")}</button></div><div class="axis-inputs">${xyz.map((v, i) => field(v, i, "xyz")).join("")}</div><div class="axis-inputs">${rpy.map((v, i) => field(v, i, "rpy")).join("")}</div><p class="property-sub">${tr("位置单位 m；旋转单位 rad。编辑安装坐标，不改变单关节的自由度。", "Position in m; rotation in rad. Edits the mounting frame, not the joint DOF.")}</p><button id="origin-apply" class="button button-small full-width">${tr("应用原点", "Apply origin")}</button><label class="field-label" for="joint-type">${tr("关节类型", "Joint type")}</label><select id="joint-type" class="number-field">${["fixed", "revolute", "continuous", "prismatic"].map((t) => `<option ${t === d.type ? "selected" : ""}>${t}</option>`).join("")}</select><label class="field-label" for="joint-parent">${tr("父零件", "Parent link")}</label><select id="joint-parent" class="number-field">${Object.keys(
    robot.links,
  )
    .filter((n) => n !== d.child)
    .map(
      (n) =>
        `<option value="${escapeHtml(n)}" ${n === d.parent ? "selected" : ""}>${escapeHtml(n)}</option>`,
    )
    .join(
      "",
    )}</select><button id="joint-connection-apply" class="button button-small full-width">${tr("应用连接", "Apply connection")}</button></div>`;
  const limits = document.createElement("div");
  limits.className = "ros-limits";
  const bounds = {};
  const applyConnection = card.querySelector("#joint-connection-apply");
  const preserveLabel = document.createElement("label");
  preserveLabel.className = "check-field";
  const preserve = document.createElement("input");
  preserve.type = "checkbox";
  preserve.id = "connection-preserve";
  preserve.checked =
    robotDoc.documentElement.getAttribute("name") === "mesh_assembly";
  preserveLabel.append(
    preserve,
    tr("保留零位装配位置", "Keep geometry at zero pose"),
  );
  const jointType = card.querySelector("#joint-type");
  const changeType = () => {
    limits.replaceChildren();
    const type = jointType.value;
    if (!["revolute", "prismatic"].includes(type)) return;
    for (const key of ["lower", "upper"]) {
      const field = document.createElement("input"),
        label = document.createElement("label");
      field.type = "number";
      field.className = "number-field";
      field.step = "any";
      field.id = "connection-" + key;
      field.value = d.type === type ? (d.limit?.getAttribute(key) ?? "") : "";
      label.textContent =
        (key === "lower" ? tr("下限", "Lower") : tr("上限", "Upper")) +
        (type === "prismatic" ? " · m" : " · rad");
      label.append(field);
      limits.append(label);
      bounds[key] = field;
    }
  };
  changeType();
  jointType.onchange = changeType;
  applyConnection.before(limits, preserveLabel);
  $("inspector-content").append(card);
  $("origin-translate").onclick = () => attachGizmo(name, "translate");
  $("origin-rotate").onclick = () => attachGizmo(name, "rotate");
  $("origin-done").onclick = detachGizmo;
  $("origin-apply").onclick = () => {
    const values = (kind) =>
      [...card.querySelectorAll(`[data-origin="${kind}"]`)].map((el) =>
        Number(el.value),
      );
    applyJointOrigin(name, values("xyz"), values("rpy"));
    detachGizmo();
  };
  $("joint-connection-apply").onclick = async () => {
    if (scanBusy || loading) return;
    flushHistory();
    if ($("source-editor").value !== robotXml)
      return toast(tr("请先应用源码修改", "Apply source changes first"));
    const edit = {
      name,
      type: jointType.value,
      parent: $("joint-parent").value,
    };
    const changingType = edit.type !== d.type;
    if (["prismatic", "revolute"].includes(edit.type)) {
      for (const key of ["lower", "upper"]) {
        if (!Number.isFinite(bounds[key].valueAsNumber))
          return toast(tr("请填写已知的上下限", "Provide known bounds first"));
        edit[key] = bounds[key].valueAsNumber;
      }
    }
    if (changingType && edit.type !== "fixed") {
      const axis = ["x", "y", "z"].map((k) => $("axis-" + k).valueAsNumber);
      if (Math.hypot(...axis) > 0) edit.axis = axis;
    }
    if (preserve.checked) {
      for (const key of ["xyz", "rpy"]) {
        const values = [
          ...card.querySelectorAll('[data-origin="' + key + '"]'),
        ].map((f) => f.valueAsNumber);
        if (
          values.some(
            (v, i) => v !== Number((key === "xyz" ? xyz : rpy)[i].toFixed(4)),
          )
        )
          edit[key] = values;
      }
    }
    let doc;
    try {
      doc = preparePlan(
        robotDoc,
        {
          version: 1,
          revision,
          preserveAssembly: preserve.checked,
          joints: [edit],
        },
        revision,
      ).doc;
    } catch (error) {
      return toast(error.message);
    }
    const snapshot = configSnapshot();
    snapshot.xml = new XMLSerializer().serializeToString(doc);
    snapshot.configuration = "已配置";
    if (changingType) delete snapshot.angles[name];
    if (
      await loadRobot(snapshot.xml, currentName, meshFiles, false, true, {
        snapshot,
        keepHistory: true,
      })
    ) {
      recordHistoryNow("连接编辑");
      selectJoint(name);
    }
  };
}
function applyJointOrigin(name, xyz, rpy) {
  if (scanBusy || loading || ![...xyz, ...rpy].every(Number.isFinite)) return;
  const d = jointDetails(name);
  if (!d) return;
  let origin = d.node.querySelector(":scope > origin");
  if (!origin) {
    origin = robotDoc.createElement("origin");
    d.node.append(origin);
  }
  const oldXYZ = split3(origin.getAttribute("xyz")),
    oldRPY = split3(origin.getAttribute("rpy")),
    values = [...d.live.jointValue];
  const update = (pos, rot) => {
    d.live.position.fromArray(pos);
    d.live.quaternion.setFromEuler(new Euler(...rot, "ZYX"));
    d.live.origPosition = d.live.position.clone();
    d.live.origQuaternion = d.live.quaternion.clone();
    d.live.jointValue.fill(NaN);
    d.live.setJointValue(...values);
    robot.updateMatrixWorld(true);
  };
  update(xyz, rpy);
  const collision = interferenceEnabled ? findSelfCollision() : null;
  if (collision) {
    update(oldXYZ, oldRPY);
    if (gizmoJoint === name) {
      gizmoProxy.position.fromArray(oldXYZ);
      gizmoProxy.quaternion.setFromEuler(new Euler(...oldRPY, "ZYX"));
    }
    return setStatus(
      `干涉停测：${collision.a} 与 ${collision.b} 碰撞，已回退到安全角度`,
    );
  }
  origin.setAttribute("xyz", xyz.join(" "));
  origin.setAttribute("rpy", rpy.join(" "));
  commitDocument("安装原点");
  document.querySelectorAll("[data-origin]").forEach((input) => {
    input.value = (input.dataset.origin === "xyz" ? xyz : rpy)[
      Number(input.dataset.index)
    ].toFixed(4);
  });
}
function motionTips() {
  const incoming = new Map(),
    parents = new Set();
  for (const j of robotDoc.querySelectorAll(":scope > joint")) {
    const parent = j.querySelector("parent").getAttribute("link");
    parents.add(parent);
    incoming.set(j.querySelector("child").getAttribute("link"), {
      parent,
      moving: ["continuous", "revolute", "prismatic"].includes(
        j.getAttribute("type"),
      ),
    });
  }
  const tips = [];
  for (const link of robotDoc.querySelectorAll(":scope > link")) {
    const name = link.getAttribute("name");
    if (parents.has(name) || !robot.links[name]) continue;
    let cursor = name,
      count = 0;
    while (incoming.has(cursor)) {
      const joint = incoming.get(cursor);
      if (joint.moving) count++;
      cursor = joint.parent;
    }
    if (count)
      tips.push({ name, count, visual: !!link.querySelector("visual") });
  }
  return tips
    .sort((a, b) => b.count - a.count || Number(b.visual) - Number(a.visual))
    .map((t) => t.name);
}
let manualTarget = null;
$("tcp-link").addEventListener("change", (e) => {
  manualTarget = e.target.value;
});
function populateTcpTargets(preserve = true) {
  const select = $("tcp-link");
  if (!select || !robot) return;
  select.replaceChildren();
  const names = new Set([...motionTips(), ...Object.keys(robot.links)]);
  for (const name of names) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    option.dataset.noTranslate = "";
    select.append(option);
  }
  if (!preserve || !names.has(manualTarget)) manualTarget = null;
  if (manualTarget) select.value = manualTarget;
}
async function saveProject() {
  if (!robot || (scanBusy && !scanTask) || loading) return;
  flushHistory();
  const button = $("save-project");
  button.disabled = true;
  try {
    const zip = await packProject(configSnapshot(), meshFiles);
    download("Vekiro.urdfw", zip, "application/zip");
    dirty = false;
    const message = tr("工程与网格已打包，请检查下载", "Project packaged. Check your downloads.");
    setStatus(message);
    toast(message);
  } catch (error) {
    setStatus(`错误：${error.message}`);
  } finally {
    button.disabled = false;
  }
}
async function readModelFile(read) {
  loading = true;
  setScanBusy(false);
  try {
    return await read();
  } finally {
    loading = false;
    setScanBusy(false);
  }
}
async function openProject(file) {
  if (scanBusy || loading) return;
  try {
    const project = unpackProject(
      new Uint8Array(await readModelFile(() => file.arrayBuffer())),
    );
    await loadRobot(
      project.snapshot.xml,
      file.name,
      project.files,
      false,
      false,
      { snapshot: project.snapshot },
    );
  } catch (error) {
    setStatus(`导入失败：${error.message}`);
  }
}
function buildMeshAssembly(files) {
  const scale = $("mesh-units").value === "mm" ? 0.001 : 1;
  const doc = document.implementation.createDocument(null, "robot");
  doc.documentElement.setAttribute("name", "mesh_assembly");
  const add = (parent, tag, attrs = {}) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    parent.append(el);
    return el;
  };
  add(doc.documentElement, "link", { name: "assembly_base" });
  files
    .filter((f) => /\.stl$/i.test(f.relativePath))
    .forEach((file, index) => {
      const name = "part_" + String(index + 1).padStart(2, "0"),
        link = add(doc.documentElement, "link", { name });
      for (const kind of ["visual", "collision"])
        add(add(add(link, kind), "geometry"), "mesh", {
          filename: file.relativePath,
          scale: [scale, scale, scale].join(" "),
        });
      const joint = add(doc.documentElement, "joint", {
        name: name + "_mount",
        type: "fixed",
      });
      add(joint, "parent", { link: "assembly_base" });
      add(joint, "child", { link: name });
    });
  return new XMLSerializer().serializeToString(doc);
}
async function importFiles(files) {
  if (scanBusy || loading || $("ros-dialog").open)
    return toast("安全扫描结束或停止后再载入模型");
  const all = [...files];
  if (all.reduce((n, f) => n + f.size, 0) > 200 * 1024 * 1024)
    return toast("Import limit: 200 MB");
  if (all.length === 1 && /\.urdfw$/i.test(all[0].name))
    return openProject(all[0]);
  const urdfs = all.filter((f) => /\.urdf$/i.test(f.name));
  const models = urdfs.length
    ? urdfs
    : all.filter(
        (f) => /\.xml$/i.test(f.name) && !/^package\.xml$/i.test(f.name),
      );
  if (models.length > 1)
    return toast(
      tr(
        "包含多个 URDF，请只保留目标模型后重新选择。",
        "Multiple URDF files found. Select one model with its assets.",
      ),
    );
  if (!models.length && !all.some((f) => /\.stl$/i.test(f.name)))
    return toast("请选择 URDF、STL 或 .urdfw 工程");
  const assets = all
    .filter((f) => /\.(stl|dae|obj|png|jpe?g)$/i.test(f.name))
    .map((f) => ({
      file: f,
      relativePath: f.webkitRelativePath || f.name,
      url: URL.createObjectURL(f),
    }));
  let xml;
  try {
    xml = models.length
      ? await readModelFile(() => models[0].text())
      : buildMeshAssembly(assets);
  } catch (error) {
    for (const { url } of assets) URL.revokeObjectURL(url);
    setStatus("导入失败：" + error.message);
    return;
  }
  const success = await loadRobot(
    xml,
    models[0]?.name || "STL assembly",
    assets,
    Boolean(models.length),
  );
  if (success && !models.length) {
    setConfigState("已配置");
    setStatus(
      tr(
        "STL 已生成固定装配；请选择零件设置连接、关节类型及原点。",
        "STL fixed assembly created. Select parts to set connections, joint types and origins.",
      ),
    );
    recordHistory("STL 装配");
  }
}

async function loadGo2() {
  if (scanBusy || loading) return;
  try {
    setStatus("正在加载 Unitree Go2 模型…");
    const xml = await readModelFile(async () => {
      const response = await fetch("/robots/unitree-go2/go2_description.urdf");
      if (!response.ok) throw Error("URDF HTTP " + response.status);
      return response.text();
    });
    const meshNames = [
      "base.dae",
      "calf_mirror.dae",
      "calf.dae",
      "foot.dae",
      "hip.dae",
      "thigh_mirror.dae",
      "thigh.dae",
    ];
    // Retain loaded assets like an imported project, even if the launcher exits.
    const meshes = await readModelFile(() =>
      Promise.all(
        meshNames.map(async (name) => {
          const response = await fetch("/robots/unitree-go2/dae/" + name);
          if (!response.ok) throw Error(name + " HTTP " + response.status);
          return new File([await response.blob()], name);
        }),
      ),
    );
    const files = meshes.map((file) => ({
      relativePath: `go2_description/dae/${file.name}`,
      file,
      url: URL.createObjectURL(file),
    }));
    await loadRobot(xml, "Unitree Go2 · 官方描述", files, true, false, {
      unitree: true,
    });
  } catch (error) {
    setStatus("Go2 模型加载失败");
    toast(`加载失败：${error.message}`);
  }
}

$("save-project").addEventListener("click", saveProject);
$("open-project").addEventListener("click", () => $("project-picker").click());
$("project-picker").addEventListener("change", (e) => {
  if (e.target.files[0]) openProject(e.target.files[0]);
  e.target.value = "";
});
renderer.domElement.addEventListener("dblclick", detachGizmo);
$("part-search").addEventListener("input", (e) => {
  const q = e.target.value.toLowerCase();
  document
    .querySelectorAll(".tree-row")
    .forEach(
      (row) =>
        (row.hidden = !(row.dataset.name || row.dataset.joint || "")
          .toLowerCase()
          .includes(q)),
    );
});
window.addEventListener("beforeunload", (event) => {
  if (dirty || ($("source-editor").value !== robotXml && robotDoc)) {
    event.preventDefault();
    event.returnValue = "";
  }
});
window.addEventListener("error", (event) =>
  appendError(event.message || "Unexpected application error"),
);
window.addEventListener("unhandledrejection", (event) => {
  appendError(event.reason?.message || String(event.reason));
  setScanBusy(false);
  setConfigState("已配置");
});
renderer.domElement.addEventListener("webglcontextlost", (event) => {
  event.preventDefault();
  analysisGeneration++;
  setStatus(
    tr(
      "错误：图形上下文丢失，请保存工程后刷新页面。",
      "Error: graphics context lost. Save the project, then reload.",
    ),
  );
});

$("load-model").addEventListener("click", () => $("file-picker").click());
$("open-from-empty").addEventListener("click", () => $("file-picker").click());
$("undo-config").addEventListener("click", undoConfig);
$("redo-config").addEventListener("click", redoConfig);
$("help-button").addEventListener("click", () => openInfo("help"));
$("about-button").addEventListener("click", () => openInfo("about"));
$("close-info").addEventListener("click", () => $("info-dialog").close());
$("load-folder").addEventListener("click", () => $("folder-picker").click());
$("file-picker").addEventListener("change", (e) => {
  const files = [...(e.target.files || [])];
  if (files.length) importFiles(files);
  e.target.value = "";
});
$("folder-picker").addEventListener("change", (e) => {
  const files = [...(e.target.files || [])];
  if (files.length) importFiles(files);
  e.target.value = "";
});
$("sample-model").addEventListener("click", loadGo2);
$("lab-open").onclick = () =>
  openLab(tr, async (xml) => {
    if (loading || scanBusy) return false;
    if (
      robotDoc &&
      (dirty || !unitreeModel || $("source-editor").value !== robotXml) &&
      !confirm(tr("替换当前模型与编辑历史？", "Replace the model and history?"))
    )
      return false;
    const ok = await loadRobot(xml, "ROS 2 Lab", [], false);
    if (ok) {
      dirty = true;
      $("part-search").value = "";
      buildTree();
    }
    return ok;
  });
$("draft-open").addEventListener("click", () => {
  if (loading || scanBusy) return;
  openDraft(async ({ xml, angles, originals }) => {
    if (loading || scanBusy) return false;
    if (
      robotDoc &&
      (dirty || $("source-editor").value !== robotXml || !unitreeModel) &&
      !confirm(
        tr(
          "载入 Draft 会替换当前模型和历史。继续吗？",
          "Replace current model and history with Draft?",
        ),
      )
    )
      return false;
    const ok = await loadRobot(xml, "Draft Cheetah", [], false, false, {
      snapshot: { angles, originals },
    });
    if (ok) dirty = true;
    return ok;
  }, tr);
});
$("export-urdf").addEventListener("click", exportUrdf);
$("export-pose").addEventListener("click", exportPose);
$("frame-model").addEventListener("click", frameModel);
$("reset-view").addEventListener("click", () => {
  frameModel();
  toast("视角已重置");
});
$("toggle-collision").addEventListener("click", () => {
  showCollision = !showCollision;
  if (robot)
    robot.traverse((o) => {
      if (o.isURDFVisual) o.visible = !showCollision;
      if (o.isURDFCollider) o.visible = showCollision;
    });
  syncVisibility();
  $("toggle-collision").textContent = showCollision
    ? "显示视觉模型"
    : "显示碰撞体";
  $("toggle-collision").classList.toggle("button-primary", showCollision);
});
$("interference-toggle").addEventListener("click", () => {
  interferenceEnabled = !interferenceEnabled;
  collisionStop = false;
  const button = $("interference-toggle");
  button.textContent = `干涉停测：${interferenceEnabled ? "开" : "关"}`;
  button.setAttribute("aria-pressed", String(interferenceEnabled));
  button.classList.toggle("button-primary", interferenceEnabled);
  setStatus(interferenceEnabled ? "干涉监测已开启" : "干涉监测已关闭");
});
$("scan-all").addEventListener("click", () => scanAllJointRanges());
$("scan-tcp").addEventListener("click", () => scanTcpWorkspace());
$("configure-all").addEventListener("click", autoConfigureRobot);
$("apply-ranges").addEventListener("click", () => {
  if (scanBusy || !rangeCandidates.size) return;
  if ($("source-editor").value !== robotXml)
    return toast(tr("请先应用源码修改", "Apply source edits first"));
  for (const [name, c] of rangeCandidates) {
    const d = jointDetails(name);
    if (!d || d.type === "continuous") continue;
    const limit = d.node.querySelector(":scope > limit");
    if (limit) {
      limit.setAttribute("lower", String(c.lower));
      limit.setAttribute("upper", String(c.upper));
      d.live.limit.lower = c.lower;
      d.live.limit.upper = c.upper;
    }
  }
  commitDocument("应用候选范围");
  toast("已应用包含载入姿态的候选范围，请复核");
});
$("distribute-mass").addEventListener("click", distributeMassByVolume);
$("confirm-integration").addEventListener("click", () => {
  if (!robotDoc || !integrationSummary) return;
  $("integration-badge").textContent = tr("已确认", "Confirmed");
  $("integration-badge").classList.add("success");
  $("integration-status").textContent = tr(
    "配置结果已确认。选择传感器和软件栈后，即可生成项目实施指南与可复制提示词。",
    "Configuration reviewed. Select sensors and software targets to generate the project guide and copyable prompts.",
  );
  $("confirm-integration").classList.add("hidden");
  $("integration-options").classList.remove("hidden");
  $("integration-options").scrollIntoView({
    block: "nearest",
    behavior: "smooth",
  });
});
$("generate-integration").addEventListener("click", () => {
  if (!robotDoc || !integrationSummary) return;
  integrationGuide = buildIntegrationGuide(makeIntegrationOptions());
  integrationPrompt = buildUnifiedPrompt(integrationGuide, language);
  $("integration-preview").value = integrationGuide;
  $("integration-output").classList.remove("hidden");
  setStatus(
    tr(
      "ROS、Gazebo 与 PyTorch 实施指南已生成",
      "ROS, Gazebo, and PyTorch guide generated",
    ),
  );
});
$("copy-integration").addEventListener("click", async () => {
  if (!integrationPrompt) return;
  try {
    await navigator.clipboard.writeText(integrationPrompt);
    toast(
      tr(
        "已复制 ROS/Gazebo/PyTorch 提示词",
        "ROS/Gazebo/PyTorch prompts copied",
      ),
    );
  } catch {
    const area = $("integration-preview");
    area.focus();
    area.select();
    toast(
      tr(
        "自动复制受浏览器限制，请按 Ctrl+C",
        "Clipboard blocked; press Ctrl+C to copy",
      ),
    );
  }
});
$("download-integration").addEventListener("click", () => {
  if (!integrationGuide) return;
  download(
    "Vekiro-ROS-Gazebo-PyTorch-实施指南.md",
    integrationGuide,
    "text/markdown;charset=utf-8",
  );
  toast(tr("实施指南已下载", "Implementation guide downloaded"));
});
$("cancel-scan").addEventListener("click", () => {
  if (!scanBusy) return;
  scanTask?.cancel();
  analysisGeneration++;
  $("cancel-scan").disabled = true;
  setStatus("正在停止分析并恢复扫描前姿态…");
});
$("refresh-model").addEventListener(
  "click",
  () =>
    robotDoc &&
    loadRobot($("source-editor").value, currentName, meshFiles, true, false, {
      unitree: unitreeModel,
    }),
);
$("validate-model").addEventListener("click", () => {
  const r = updateValidation();
  toast(r?.errors.length ? `发现 ${r.errors.length} 个错误` : "检查完成");
});
window.addEventListener("keydown", (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (
    $("ros-dialog").open ||
    document.querySelector(".draft-studio[open],.lab-dialog[open]")
  )
    return;
  const target = event.target;
  if (target?.matches('input,textarea,[contenteditable="true"]')) return;
  if (event.key.toLowerCase() === "z") {
    event.preventDefault();
    event.shiftKey ? redoConfig() : undoConfig();
  } else if (event.key.toLowerCase() === "y") {
    event.preventDefault();
    redoConfig();
  }
});
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) document.body.classList.remove("dragging");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
});
viewport.addEventListener("dragover", (e) => e.preventDefault());
const dictionary = {
  自动配置结果确认: "Automatic Configuration Receipt",
  等待自动配置完成: "Waiting for automatic configuration",
  待确认: "Review required",
  "确认结果，继续选择方案": "Confirm result and choose a plan",
  选择后续技术方案: "Choose integration targets",
  "ROS 目标环境": "ROS target environment",
  "Gazebo 目标版本": "Gazebo target version",
  视觉方案: "Vision mode",
  "纯单目视觉（RGB）": "Monocular vision (RGB)",
  双目视觉与深度: "Stereo vision and depth",
  "RGB-D 深度相机": "RGB-D depth camera",
  暂不配置相机: "No camera for now",
  "超声波 / 声呐测距": "Ultrasonic / sonar ranging",
  "LiDAR / 激光雷达": "LiDAR",
  "生成 PyTorch 感知训练与推理计划":
    "Generate a PyTorch perception training and inference plan",
  包含强化学习环境与训练计划: "Include an RL environment and training plan",
  生成实施指南和提示词: "Generate guide and prompts",
  "指南已生成，可复制提示词交给编程助手，或下载 Markdown 文档。":
    "Guide generated. Copy the prompts into a coding assistant or download the Markdown file.",
  复制提示词: "Copy prompts",
  下载实施指南: "Download implementation guide",
  "生成的 ROS、Gazebo、PyTorch 实施指南":
    "Generated ROS, Gazebo, and PyTorch guide",
  "例如 ROS 2 Jazzy + Ubuntu 24.04；留空则要求生成提示词先核实":
    "For example, ROS 2 Jazzy + Ubuntu 24.04; leave blank to request version verification",
  "例如 Gazebo Harmonic；留空则要求先核实兼容性":
    "For example, Gazebo Harmonic; leave blank to verify compatibility",
  未配置: "Not configured",
  已配置: "Configured",
  自动配置中: "Auto-configuring",
  已自动配置: "Auto-configured",
  "一键配置 URDF": "Auto-configure URDF",
  选中关节安全范围: "Selected joint safety range",
  旋转轴: "Rotation Axis",
  应用轴向: "Apply Axis",
  关节限制: "Joint Limits",
  速度上限: "Velocity limit",
  最大扭矩: "Maximum torque",
  留空沿用默认: "Leave blank for default",
  按体积分配质量: "Distribute Mass by Volume",
  "总质量分配（按 STL 体积比例）": "Total mass (proportional to STL volume)",
  总质量: "Total mass",
  透明度: "Opacity",
  重命名零部件: "Rename component",
  应用名称: "Apply name",
  恢复名称默认: "Restore default name",
  恢复默认透明度: "Restore default opacity",
  关联关节: "Related joints",
  选择并扫描活动角度: "Select and scan joint range",
  "扫描已手动停止，姿态已恢复": "Analysis stopped; previous pose restored",
  请先开启干涉停测: "Enable collision stop first",
  "名称需以英文字母开头，只能含字母、数字和下划线":
    "Use a letter first, then letters, numbers, or underscores",
  "该 Link 名称已存在": "This Link name is already in use",
  "请输入大于 0 的总质量（kg）": "Enter a total mass greater than 0 kg",
  "请至少勾选一个具有可用视觉网格的 Link":
    "Select at least one Link with usable visual meshes",
  "总质量已写入 URDF": "Total mass written to URDF",
  "单个 URDF revolute joint 有一个轴。多轴动作通过关节链组合。":
    "Each URDF revolute joint has one axis. Combine joints in a chain for multi-axis motion.",
  "速度上限 · rad/s": "Velocity limit · rad/s",
  "最大扭矩 / 推力 · N·m 或 N": "Maximum torque / force · N·m or N",
  "勾选并填值后写入 URDF；留空则不写该限制。":
    "Check and enter a value to write it to the URDF; leave blank to omit the limit.",
  "载入模型后显示可分配 Link": "Available Links appear after loading a model",
  "按选中 Link 的视觉网格体积占比分配；缺少视觉网格的 Link 不参与。":
    "Allocate by selected Link visual mesh volume. Links without visual meshes are excluded.",
  没有检测到可用于体积估算的视觉网格:
    "No visual meshes available for volume estimates",
  模型结构: "Robot Structure",
  检查器: "Inspector",
  等待模型: "Waiting for model",
  "导入 URDF 文件开始配置": "Import a URDF file to begin",
  "Draft · 四足设计": "Draft · Quadruped",
  "ROS 2 · 模板": "ROS 2 · Lab",
  "导入 URDF 或打开示例": "Import a URDF or load the sample",
  打开文件夹: "Open Folder",
  "打开 URDF": "Open URDF",
  帮助: "Help",
  关于: "About",
  导出模型: "Export Model",
  撤销: "Undo",
  重做: "Redo",
  "载入 Unitree Go2 实机描述": "Load Unitree Go2 Model",
  "URDF 与网格来源见项目许可文件":
    "URDF and mesh sources are listed in the license notices",
  三维视图: "3D View",
  "URDF 源码": "URDF Source",
  应用并预览: "Apply & Preview",
  返回三维视图: "Back to 3D View",
  未应用: "Unsaved",
  显示碰撞体: "Show Collisions",
  显示视觉模型: "Show Visual Model",
  "干涉停测：开": "Collision Stop: On",
  "干涉停测：关": "Collision Stop: Off",
  扫描全部安全范围: "Scan Joint Safety Ranges",
  "扫描末端 XYZ + 姿态": "Scan End-Effector XYZ + Orientation",
  停止分析: "Stop Analysis",
  适配视图: "Frame Model",
  "打开或拖入 URDF 文件": "Open or drop a URDF file",
  "支持 URDF 与相对路径的 STL / DAE / OBJ 网格":
    "URDF with relative STL / DAE / OBJ meshes supported",
  "选择 URDF 文件": "Choose URDF File",
  "左键旋转 · 右键平移 · 滚轮缩放":
    "Left-drag to orbit · Right-drag to pan · Scroll to zoom",
  扫描活动角度: "Scan Joint Range",
  准备就绪: "Ready",
  左键拖动关节可直接配置: "Drag a joint in the viewport to configure",
  配置时间线: "Configuration Steps",
  "点击节点可恢复 · Ctrl+Z 撤销 · Ctrl+Y 重做":
    "Click a step to restore · Ctrl+Z undo · Ctrl+Y redo",
  错误日志: "Error Log",
  暂无错误记录: "No errors recorded",
  安全范围结果: "Safety Range Results",
  导出与验证: "Export & Validate",
  等待导入模型: "Waiting for a model",
  "导出当前姿态 JSON": "Export Current Pose JSON",
  重新检查模型: "Validate Model Again",
  选择一个关节: "Select a Joint",
  "在模型结构中选择关节，然后拖动滑块预览姿态。":
    "Select a joint in the tree, then drag its slider to preview.",
  关节属性: "Joint Properties",
  坐标轴: "Joint Axes",
  "连接 Link": "Connected Links",
  "父节点 · 子节点": "Parent · Child",
  零部件: "Component",
  隐藏零部件: "Hide Component",
  显示零部件: "Show Component",
  隐藏: "Hide",
  显示: "Show",
  关节: "Joint",
  安全范围: "Safety Range",
  扫描: "Scan",
  配置: "Configuration",
  步骤: "Step",
  起点: "Start",
  已加载: "Loaded",
  官方描述: "official model",
  正在加载: "Loading",
  正在扫描: "Scanning",
  扫描完成: "Scan complete",
  逐关节安全范围扫描完成: "Joint safety range scan complete",
  "末端 XYZ + Roll/Pitch/Yaw 采样完成":
    "End-effector XYZ + Roll/Pitch/Yaw sampling complete",
  无干涉采样: "Collision-free samples",
  干涉采样: "Colliding samples",
  可动关节: "Movable Joints",
  固定: "Fixed",
  连续: "Continuous",
  转动: "Revolute",
  移动: "Prismatic",
  导入失败: "Import failed",
  检查完成: "Validation complete",
  发现: "Found",
  个错误: " errors",
  已导出: "Exported",
  "URDF 已导出": "URDF exported",
  "姿态 JSON 已导出": "Pose JSON exported",
  干涉停测: "Collision stop",
  与: "and",
  碰撞: "collide",
  已回退到安全角度: "returned to the last safe angle",
  已恢复: "Restored",
  请先载入模型: "Load a model first",
  "请先导入 URDF": "Import a URDF first",
  干涉监测已开启: "Collision monitoring enabled",
  干涉监测已关闭: "Collision monitoring disabled",
  自动检测完成: "Automatic model check complete",
  自动检测与配置完成: "Automatic analysis and configuration complete",
  "没有 collision 几何": "no collision geometry",
  开始配置并扫描全部关节范围: "configuring and scanning all joint ranges",
  开始采样末端六维工作空间:
    "scanning the six-dimensional end-effector workspace",
  视角已重置: "View reset",
  可视模型: "Visual Model",
  错误: "Error",
  检查: "Validate",
  停止: "Stop",
  旋转: "Rotate",
  平移: "Pan",
  滚轮缩放: "scroll to zoom",
  选择: "Select",
  应用: "Apply",
  导出: "Export",
  姿态: "Pose",
  模型: "Model",
  "AI · 工程助手": "AI · Engineering assistant",
  "API · 生成配置方案": "API · Generate plan",
  "查看将发送的文本": "Review outgoing text",
  "服务": "Provider",
  "协议": "Protocol",
  "完整请求地址": "Full endpoint URL",
  "仅本次打开有效": "Cleared on close",
  "附系统摘要": "Include system",
  "附模型参数": "Include model",
  "测试连接": "Test connection",
  "发送问题": "Send",
  "停止等待": "Cancel",
  "复制回答": "Copy answer",
  "检查 JSON 并预览": "Validate JSON and preview",
  "例如：在当前系统上如何排查五路 IMU 数据丢包？": "How can I diagnose packet loss from five IMUs on this system?",
  "仅手动请求。检查目标地址，外部服务可能计费。模型参数含名称、尺寸等，不含网格文件。请勿粘贴密钥、定位或个人信息。": "Check the destination before sending. Charges may apply. Model data includes names and dimensions but no mesh files. Omit credentials, locations and personal data.",
  "查找零件或关节": "Find a link or joint",
  "输入名称筛选": "Filter by name",
  打开工程: "Open project",
  保存工程: "Save project",
  分析末端: "Tool frame",
  "STL 单位": "STL units",
  "WebGL 视图": "WebGL view",
  自动配置安全范围: "Auto-configured ranges",
  逐关节安全范围: "Joint ranges",
  包含载入姿态: "includes initial pose",
  未找到包含载入姿态的安全区: "no valid interval around initial pose",
  无安全采样点: "no valid samples",
  末端六维空间包络: "End-effector workspace",
  "末端 Link": "Tool link",
  "低差异关节空间采样包络；不表示包络内每个目标都可达。": "Sampled envelope only. Some targets inside may be unreachable.",
  "首个干涉对": "First contact",
  "没有采到无干涉姿态": "No collision-free samples",
  "无碰撞对，仅为运动学包络。": "No collision pairs. Kinematic envelope only.",
  "报告中的末端数量": "Tool frames in report",
  "为零质量固定坐标系；动力学导出时需与父刚体合并": "is a massless fixed frame. Merge with its parent for dynamics.",
  "总质量分配（按封闭网格体积比例）": "Allocate mass by closed mesh volume",
  "应用候选关节范围": "Apply candidate joint ranges",
  "工程与网格已打包，请检查下载": "Project packaged. Check your downloads.",
};
const dictionaryEntries = Object.entries(dictionary).sort(
    (a, b) => b[0].length - a[0].length,
  ),
  textState = new WeakMap(),
  attributeState = new WeakMap();
function translateText(source) {
  if (language !== "en") return source;
  let result = source
    .replace(/自动扫描完成：应用 (\d+) 个候选关节范围；请复核 URDF/g, "Scan completed. Applied $1 ranges. Review the URDF.")
    .replace(/每关节 (\d+) 步；其他关节固定于当前姿态。仅“应用候选关节范围”写入每个包含起始姿态的连续安全区。/g, "$1 steps per joint with other joints held fixed. Only the continuous interval around the initial pose is applied.")
    .replace(/已应用候选范围：(\d+)；未自动改写：(\d+)。安全区按当前其余关节姿态采样，未覆盖所有姿态组合，请复核。/g, "Applied $1 ranges. Left $2 unchanged. Other joints were held fixed. Check other pose combinations separately.");
  for (const [zh, en] of dictionaryEntries) result = result.replaceAll(zh, en);
  return result;
}
function translateNode(node) {
  const parent = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
  if (
    parent?.closest(
      "#source-editor,#model-name,#robot-label,.tree-link-name,.property-title,.tree-badge,[data-no-translate]",
    )
  )
    return;
  if (node.nodeType === Node.TEXT_NODE) {
    let state = textState.get(node);
    if (!state) {
      state = { source: node.nodeValue, rendered: node.nodeValue };
      textState.set(node, state);
    } else if (node.nodeValue !== state.rendered) state.source = node.nodeValue;
    const next = translateText(state.source);
    if (next !== node.nodeValue) {
      state.rendered = next;
      node.nodeValue = next;
    } else state.rendered = node.nodeValue;
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  for (const name of ["title", "aria-label", "placeholder"])
    if (node.hasAttribute(name)) {
      let attrs = attributeState.get(node);
      if (!attrs) {
        attrs = new Map();
        attributeState.set(node, attrs);
      }
      let state = attrs.get(name);
      const value = node.getAttribute(name);
      if (!state) {
        state = { source: value, rendered: value };
        attrs.set(name, state);
      } else if (value !== state.rendered) state.source = value;
      const next = translateText(state.source);
      if (next !== value) {
        state.rendered = next;
        node.setAttribute(name, next);
      } else state.rendered = value;
    }
  for (const child of node.childNodes) translateNode(child);
}
function applyLocale() {
  refreshStudio();
  resolution.localize();
  document.documentElement.lang = language === "en" ? "en" : "zh-CN";
  const product = tr("维刻机器人工作台", "Robotics Workbench");
  $("product-name").textContent = product;
  document.title = "Vekiro " + product;
  if (!robotDoc && !loading) $("model-name").textContent = tr("等待模型","No model loaded");
  if (currentName === "Unitree Go2 · 官方描述")
    $("model-name").textContent = tr(currentName, "Unitree Go2 · official model");
  if (robotDoc && integrationSummary && !$("confirm-integration").classList.contains("hidden")) {
    showIntegrationReceipt(integrationSummary.appliedCount, integrationSummary.skippedCount, validateXml(robotDoc));
  }
  $("brand-icon").parentElement.setAttribute("aria-label", document.title);
  showModelSummary();
  showContactReview();
  translateNode(document.body);
  $("language-toggle").textContent = language === "en" ? "中文" : "English";
  $("language-toggle").title =
    language === "en" ? "Switch to Chinese" : "切换英文界面";
  $("theme-toggle").textContent = theme === "dark" ? "☼" : "☾";
  $("theme-toggle").title =
    language === "en"
      ? theme === "dark"
        ? "Switch to light theme"
        : "Switch to dark theme"
      : theme === "dark"
        ? "切换浅色主题"
        : "切换深色主题";
  if (currentInfoKind && $("info-dialog").open) {
    $("info-dialog").close();
    openInfo(currentInfoKind);
  }
}
function applyTheme() {
  requestRender();
  document.body.classList.toggle("light-mode", theme === "light");
  scene.background.set(theme === "light" ? "#f1efe9" : "#1c1d1f");
  grid.material.transparent = true;
  grid.material.opacity = theme === "light" ? 0.22 : 0.54;
  $("theme-color")?.setAttribute(
    "content",
    theme === "light" ? "#f8f7f2" : "#151516",
  );
  $("brand-icon").src =
    theme === "light"
      ? "/brand/techabj-mark-light.svg"
      : "/brand/techabj-mark.svg";
  $("theme-toggle").textContent = theme === "dark" ? "☼" : "☾";
  localStorage.setItem("techabj-theme", theme);
}
new MutationObserver((records) => {
  if (language === "en")
    for (const record of records) {
      if (record.type === "characterData") translateNode(record.target);
      else if (record.type === "attributes") translateNode(record.target);
      else for (const node of record.addedNodes) translateNode(node);
    }
}).observe(document.body, {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["title", "aria-label", "placeholder"],
});
$("language-toggle").addEventListener("click", () => {
  language = language === "en" ? "zh" : "en";
  localStorage.setItem("techabj-language", language);
  applyLocale();
});
$("theme-toggle").addEventListener("click", () => {
  theme = theme === "dark" ? "light" : "dark";
  applyTheme();
  applyLocale();
});
$("source-tab").addEventListener("click", () => {
  if (!robotDoc) return toast("请先载入模型");
  $("source-panel").classList.remove("hidden");
  $("source-editor").focus();
});
$("back-to-view").addEventListener("click", () => {
  if ($("source-editor").value !== robotXml)
    toast(
      language === "en"
        ? "Source edits are not applied yet"
        : "源码仍有未应用修改",
    );
  $("source-panel").classList.add("hidden");
});
$("source-editor").addEventListener("input", () => {
  $("source-dirty").textContent =
    $("source-editor").value === robotXml
      ? ""
      : language === "en"
        ? " · Unsaved edits"
        : " · 未应用修改";
});
$("apply-source").addEventListener("click", async () => {
  flushHistory();
  if (
    await loadRobot(
      $("source-editor").value,
      currentName,
      meshFiles,
      false,
      true,
      { keepHistory: true },
    )
  )
    recordHistoryNow("源码编辑");
});
setupRosPanel({
  updateProject:updateStudio,
  state: () => ({
    studio,
    doc: robotDoc,
    files: meshFiles,
    unitree: unitreeModel,
    revision,
    busy: scanBusy || loading,
    unapplied: !!robotDoc && $("source-editor").value !== robotXml,
    pose: jointSnapshot(),
    configuration: configurationState,
    analysis: structuredClone(analysisReports),
    collision: collisionEngine?.getDiagnostics(),
  }),
  getBounds: () => {
    const bounds = new Map();
    for (const [name, link] of Object.entries(robot.links)) {
      const box = visualBounds(link);
      if (box.size.every((v) => v > 0 && Number.isFinite(v)))
        bounds.set(name, box);
    }
    return bounds;
  },
  apply: async (doc, changes, close) => {
    flushHistory();
    const snap = configSnapshot();
    snap.xml = new XMLSerializer().serializeToString(doc);
    snap.configuration = "已配置";
    for (const c of changes)
      if (
        c.field === "type" ||
        (["upper", "lower"].includes(c.field) && c.before === null)
      )
        delete snap.angles[c.name];
    if (
      !(await loadRobot(snap.xml, currentName, meshFiles, false, true, {
        snapshot: snap,
        keepHistory: true,
      }))
    )
      throw Error($("status-message").textContent);
    recordHistoryNow("ROS 2 / AI");
    close();
    await autoConfigureRobot();
  },
  configure: autoConfigureRobot,
  stop: () => {
    if (scanBusy) $("cancel-scan").click();
  },
  download,
  tr,
});
let looseSetup={...defaults};
refreshStudio=mountStudio({
  read:()=>{
    const doc=robotDoc;
    const exo=!!doc?.querySelector('link[name="imu_back"]');
    const profiles=Object.fromEntries((studio?.streams||[]).filter(s=>s.enabled&&/^imu_(back|(left|right)_(thigh|shin))$/.test(s.frame)&&s.type==='sensor_msgs/msg/Imu').map(s=>[s.frame.slice(4),s.topic]));
    const origin=name=>split3(doc?.querySelector('joint[name="'+name+'_joint"] origin')?.getAttribute('xyz'));
    const lengths=[-origin("left_shank")[2],-origin("left_foot")[2],origin("left_thigh")[1]*2].map(v=>Math.round(v*1000));
    return {en:language==="en",light:theme==="light",setup:studio?.setup??looseSetup,version:studio?.target||"humble",profiles:exo?profiles:{},exo,model:doc?.documentElement.getAttribute("name")||"",lengths:exo&&lengths.every(v=>v>0&&v<2000)?lengths:[420,410,320]};
  },
  change:setup=>{looseSetup=setup;updateStudio({setup});refreshStudio()},
  build:async dims=>{
    if(loading||scanBusy)return false;
    if(robotDoc&&(dirty||!unitreeModel||$("source-editor").value!==robotXml)&&!confirm(tr("生成新外骨骼将替换当前模型，继续？","Replace the current model?")))return false;
    const setup=studio?.setup??looseSetup;
    const ok=await loadRobot(makeTemplate("exo",dims),"ROS 2 Lab",[],false,false,{snapshot:{studio:{setup}}});
    if(ok)dirty=true;
    return ok
  },
  ask:data=>openAssistant("",tr("请分析采集质量摘要，仅给出诊断建议。","Review this capture quality summary. Diagnostics only.")+"\n"+data),save:saveProject,download
});
theme = localStorage.getItem("techabj-theme") === "light" ? "light" : "dark";
applyTheme();
applyLocale();
if (new URLSearchParams(location.search).get("lab") === "1")
  $("lab-open").click();
else if (new URLSearchParams(location.search).get("draft") === "1")
  $("draft-open").click();
else if (new URLSearchParams(location.search).get("blank") === "1")
  setStatus("准备就绪");
else loadGo2();
