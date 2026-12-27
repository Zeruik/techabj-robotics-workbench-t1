import { Box3, Box3Helper } from "three";

// A world-space marker for this link's own visible geometry. Child links belong
// to separate bodies. The marker lives outside the robot and never receives hits.
export function selectionMarker(scene) {
  const bounds = new Box3();
  const worldBox = new Box3();
  const marker = new Box3Helper(bounds, 0xff733c);
  marker.visible = false;
  marker.name = "selection-bounds";
  marker.material.depthTest = false;
  marker.material.depthWrite = false;
  marker.material.transparent = true;
  marker.material.opacity = 0.9;
  marker.renderOrder = 100;
  marker.raycast = () => {};
  scene.add(marker);
  return (link) => {
    bounds.makeEmpty();
    if (link) {
      for (const root of link.children) {
        if (!(root.isURDFVisual || root.isURDFCollider) || !root.visible)
          continue;
        root.updateWorldMatrix(true, true);
        root.traverseVisible((mesh) => {
          if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          bounds.union(
            worldBox
              .copy(mesh.geometry.boundingBox)
              .applyMatrix4(mesh.matrixWorld),
          );
        });
      }
    }
    marker.visible = !bounds.isEmpty();
  };
}

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

// One first hit per rejected sample. View recorded readings without replaying
// an unsafe pose, changing limits, or passing imported names through innerHTML.
export function renderContacts(host, workspace, { tr, pick, joints, busy }) {
  const contacts = workspace?.firstContacts;
  const expanded = new Set(
    [...host.querySelectorAll("details[open]")].map(
      (item) => item.dataset.sample,
    ),
  );
  host.replaceChildren();
  host.hidden = !contacts?.length;
  if (host.hidden) {
    host.open = false;
    return;
  }
  const total = workspace.collisionCount + " / " + workspace.sampleCount;
  host.append(
    element("summary", tr("组合干涉 · ", "Combined contacts · ") + total),
    element(
      "p",
      tr(
        "每个干涉样本只统计首对。点零件名定位，当前姿态保持不变。",
        "First contact per rejected sample. Select a link without moving the robot.",
      ),
    ),
  );
  for (const hit of contacts) {
    const row = element("section");
    const pair = element("div");
    pair.className = "contact-pair";
    for (const name of [hit.linkA, hit.linkB]) {
      const button = element("button", name);
      button.type = "button";
      button.className = "button button-small";
      button.disabled = busy;
      button.title = tr("定位零件 ", "Locate link ") + name;
      button.addEventListener("click", () => pick(name));
      if (pair.childElementCount) pair.append(element("span", "↔"));
      pair.append(button);
    }
    const sample = element("details");
    sample.dataset.sample = String(hit.firstSample);
    const type =
      hit.type === "surface"
        ? tr("表面相交", "Surface")
        : tr("实体包含", "Containment");
    sample.append(
      element(
        "summary",
        type +
          " · " +
          hit.count +
          "×" +
          tr(" · 首次 #", " · First #") +
          hit.firstSample,
      ),
    );
    const showValues = () => {
      if (!sample.open || sample.childElementCount > 1) return;
      const list = element("dl");
      for (const [name, values] of Object.entries(hit.pose)) {
        const kind = joints[name]?.jointType;
        const unit =
          kind === "prismatic"
            ? " m"
            : ["revolute", "continuous"].includes(kind)
              ? " rad"
              : "";
        list.append(
          element("dt", name),
          element("dd", values.map((v) => v.toFixed(4)).join(", ") + unit),
        );
      }
      sample.append(list);
    };
    sample.addEventListener("toggle", showValues);
    sample.open = expanded.has(sample.dataset.sample);
    showValues();
    row.append(pair, sample);
    host.append(row);
  }
}
