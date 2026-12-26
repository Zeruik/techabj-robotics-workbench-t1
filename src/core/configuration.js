import { setLinkMass, validateUrdf } from "./urdf.js";
import { Euler, Matrix4, Vector3 } from "three";

export const children = (node, tag) =>
  Array.from(node?.childNodes || []).filter(
    (n) => n.nodeType === 1 && (!tag || n.tagName === tag),
  );
export const first = (node, tag) => children(node, tag)[0];
const attr = (n, k) => n?.getAttribute(k) ?? null;
const jointTypes = ["fixed", "continuous", "revolute", "prismatic"];
const moving = (t) => jointTypes.includes(t) && t !== "fixed";
const bounded = (t) => t === "prismatic" || t === "revolute";
const numbers = (s) => s?.trim().split(/\s+/).map(Number);
const scalar = (node, k) =>
  node?.hasAttribute(k) ? Number(attr(node, k)) : null;
const nameOf = (n) => attr(n, "name");
const poseOf = (n) => ({
  xyz: numbers(attr(first(n, "origin"), "xyz")) ?? [0, 0, 0],
  rpy: numbers(attr(first(n, "origin"), "rpy")) ?? [0, 0, 0],
});
const frameOf = (n) => {
  const { xyz, rpy } = poseOf(n);
  return new Matrix4()
    .makeRotationFromEuler(new Euler(...rpy, "ZYX"))
    .setPosition(...xyz);
};
function zeroFrames(doc) {
  const outgoing = new Map(),
    incoming = new Set();
  for (const j of children(doc.documentElement, "joint")) {
    const parent = attr(first(j, "parent"), "link"),
      child = attr(first(j, "child"), "link");
    if (!outgoing.has(parent)) outgoing.set(parent, []);
    outgoing.get(parent).push({ child, transform: frameOf(j) });
    incoming.add(child);
  }
  const root = children(doc.documentElement, "link")
    .map(nameOf)
    .find((name) => !incoming.has(name));
  const frames = new Map([[root, new Matrix4()]]);
  for (const [name, parent] of frames)
    for (const { child, transform } of outgoing.get(name) || [])
      frames.set(child, parent.clone().multiply(transform));
  return frames;
}
function geometryOf(node) {
  const shape = children(first(node, "geometry"))[0];
  const type = shape?.tagName;
  return {
    ...poseOf(node),
    type,
    ...(type === "mesh"
      ? { scale: numbers(attr(shape, "scale")) ?? [1, 1, 1] }
      : {}),
    ...(type === "box" ? { size: numbers(attr(shape, "size")) } : {}),
    ...(type === "cylinder" ? { length: scalar(shape, "length") } : {}),
    ...(["sphere", "cylinder"].includes(type)
      ? { radius: scalar(shape, "radius") }
      : {}),
  };
}
const nodeByName = (doc, tag) =>
  new Map(children(doc.documentElement, tag).map((n) => [nameOf(n), n]));
const validateKeys = (value, keys, where) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw Error(where + " must be an object");
  for (const k of Object.keys(value))
    if (!keys.includes(k)) throw Error("Unknown field: " + where + "." + k);
};
const finite = (n, label, positive = false) => {
  if (!Number.isFinite(n) || Math.abs(n) > 1e9 || (positive && n <= 0))
    throw Error("Invalid numeric value: " + label);
  return n;
};
function vector(values, label, unit = false) {
  if (!Array.isArray(values) || values.length !== 3)
    throw Error(label + " requires three numbers");
  const v = values.map((n) => finite(n, label));
  if (!unit) return v;
  const mag = Math.hypot(...v);
  if (mag < 1e-10) throw Error("Zero axis: " + label);
  return Math.abs(mag - 1) < 1e-12 ? v : v.map((n) => n / mag);
}

// A read-only, JSON-serializable view. Never expose File objects, paths or XML.
export function describeModel(doc, revision) {
  const links = [...nodeByName(doc, "link")].map(([name, n]) => {
    const inertial = first(n, "inertial");
    const tensor = first(inertial, "inertia");
    return {
      name,
      visual: children(n, "visual").length,
      collision: children(n, "collision").length,
      visuals: children(n, "visual").map(geometryOf),
      colliders: children(n, "collision").map(geometryOf),
      mass: scalar(first(inertial, "mass"), "value"),
      inertia: !!tensor,
      centerOfMass: inertial
        ? (numbers(attr(first(inertial, "origin"), "xyz")) ?? [0, 0, 0])
        : null,
      inertiaRpy: inertial
        ? (numbers(attr(first(inertial, "origin"), "rpy")) ?? [0, 0, 0])
        : null,
      tensor: tensor
        ? Object.fromEntries(
            ["ixx", "ixy", "ixz", "iyy", "iyz", "izz"].map((key) => [
              key,
              scalar(tensor, key),
            ]),
          )
        : null,
    };
  });
  const joints = [...nodeByName(doc, "joint")].map(([name, n]) => {
    const origin = first(n, "origin"),
      limit = first(n, "limit");
    return {
      name,
      type: attr(n, "type"),
      parent: attr(first(n, "parent"), "link"),
      child: attr(first(n, "child"), "link"),
      mimic: attr(first(n, "mimic"), "joint"),
      coupling: first(n, "mimic")
        ? {
            multiplier: scalar(first(n, "mimic"), "multiplier") ?? 1,
            offset: scalar(first(n, "mimic"), "offset") ?? 0,
          }
        : null,
      axis: numbers(attr(first(n, "axis"), "xyz")) ?? null,
      xyz: numbers(attr(origin, "xyz")) ?? [0, 0, 0],
      rpy: numbers(attr(origin, "rpy")) ?? [0, 0, 0],
      ...Object.fromEntries(
        ["lower", "upper", "velocity", "effort"].map((k) => [
          k,
          scalar(limit, k),
        ]),
      ),
    };
  });
  const hasParent = new Set(joints.map((j) => j.child));
  const hasChild = new Set(joints.map((j) => j.parent));
  return {
    version: 1,
    revision,
    robot: nameOf(doc.documentElement),
    root: links.find((l) => !hasParent.has(l.name))?.name,
    tips: links.filter((l) => !hasChild.has(l.name)).map((l) => l.name),
    links,
    joints,
    validation: validateUrdf(doc),
  };
}

// All edits run on a detached document and must validate as a whole before application.
export function preparePlan(source, plan, revision, bounds = new Map()) {
  validateKeys(
    plan,
    [
      "version",
      "revision",
      "normalizeAxes",
      "preserveAssembly",
      "collision",
      "inertia",
      "defaults",
      "joints",
      "masses",
    ],
    "plan",
  );
  if (plan.version !== 1 || !revision || plan.revision !== revision)
    throw Error("Stale model revision or unsupported plan version");
  for (const key of [
    "normalizeAxes",
    "collision",
    "inertia",
    "preserveAssembly",
  ])
    if (key in plan && typeof plan[key] !== "boolean")
      throw Error(key + " must be boolean");
  const defaults = plan.defaults === undefined ? {} : plan.defaults;
  validateKeys(defaults, ["angular", "linear"], "defaults");
  for (const [family, values] of Object.entries(defaults)) {
    validateKeys(values, ["velocity", "effort"], family);
    for (const [k, v] of Object.entries(values)) finite(v, k, true);
  }
  const doc = source.cloneNode(true),
    changes = [];
  const links = nodeByName(doc, "link"),
    joints = nodeByName(doc, "joint");
  function ensure(node, tag) {
    let child = first(node, tag);
    if (!child) {
      child = doc.createElement(tag);
      node.appendChild(child);
    }
    return child;
  }
  function set(n, k, v, name, field = k) {
    const before = attr(n, k);
    if (before === String(v)) return;
    n.setAttribute(k, String(v));
    changes.push({ name, field, before, after: String(v) });
  }
  function edits(list, allowed, targets, label) {
    const result = new Map();
    if (list === undefined) return result;
    if (!Array.isArray(list) || list.length > targets.size)
      throw Error("Invalid " + label + " list");
    for (const item of list) {
      validateKeys(item, allowed, label);
      if (!targets.has(item.name) || result.has(item.name))
        throw Error("Unknown or repeated " + label + ": " + item.name);
      result.set(item.name, item);
    }
    return result;
  }
  const patches = edits(
    plan.joints,
    [
      "name",
      "type",
      "parent",
      "axis",
      "xyz",
      "rpy",
      "lower",
      "upper",
      "velocity",
      "effort",
    ],
    joints,
    "joint",
  );
  const masses = edits(plan.masses, ["name", "kg"], links, "mass");
  for (const [name, j] of joints) {
    const patch = patches.get(name) || {};
    const old = attr(j, "type");
    if (!jointTypes.includes(old)) {
      if (patches.has(name)) throw Error("Unsupported joint type: " + old);
      continue;
    }
    if (first(j, "mimic") && patches.has(name))
      throw Error("Edit the source of mimic joint: " + name);
    if ("parent" in patch) {
      if (!links.has(patch.parent)) throw Error("Unknown parent for " + name);
      set(first(j, "parent"), "link", patch.parent, name, "parent");
    }
    for (const key of ["xyz", "rpy"])
      if (key in patch)
        set(
          ensure(j, "origin"),
          key,
          vector(patch[key], key).join(" "),
          name,
          "origin." + key,
        );
    const type = "type" in patch ? patch.type : old;
    if (!jointTypes.includes(type))
      throw Error("Unsupported joint type: " + type);
    if (type !== old) {
      if (
        first(j, "safety_controller") ||
        first(j, "calibration") ||
        first(j, "dynamics") ||
        [...joints.values()].some(
          (n) => attr(first(n, "mimic"), "joint") === name,
        )
      )
        throw Error(
          "Review coupled joint metadata before changing type: " + name,
        );
      set(j, "type", type, name);
      if (
        (old === "prismatic") !== (type === "prismatic") ||
        type === "fixed" ||
        old === "fixed"
      ) {
        const limit = first(j, "limit");
        if (limit) {
          changes.push({
            name,
            field: "limit",
            before: Array.from(limit.attributes)
              .map((a) => a.name + "=" + a.value)
              .join(" "),
            after: null,
          });
          j.removeChild(limit);
        }
      }
      if (type === "continuous")
        for (const k of ["lower", "upper"]) {
          const limit = first(j, "limit");
          if (limit?.hasAttribute(k)) {
            changes.push({
              name,
              field: k,
              before: attr(limit, k),
              after: null,
            });
            limit.removeAttribute(k);
          }
        }
    }
    if (!moving(type)) {
      if (
        ["axis", "velocity", "effort", "lower", "upper"].some((k) => k in patch)
      )
        throw Error("Fixed joint: " + name);
      continue;
    }
    const axis = first(j, "axis");
    if ("axis" in patch || plan.normalizeAxes || type !== old) {
      const existing = numbers(attr(axis, "xyz"));
      const raw =
        "axis" in patch
          ? patch.axis
          : existing && Math.hypot(...existing) > 1e-10
            ? existing
            : [1, 0, 0];
      set(
        ensure(j, "axis"),
        "xyz",
        vector(raw, "axis", true).join(" "),
        name,
        "axis",
      );
    }
    for (const k of ["lower", "upper"]) {
      if (k in patch) {
        if (!bounded(type))
          throw Error("Position limits require a bounded joint: " + name);
        set(ensure(j, "limit"), k, finite(patch[k], k), name);
      }
      if (
        bounded(type) &&
        !first(j, "limit")?.hasAttribute(k) &&
        (type !== old ||
          ["velocity", "effort", "lower", "upper"].some((k) => k in patch))
      )
        throw Error("Specify lower and upper first: " + name);
    }
    const family = defaults[type === "prismatic" ? "linear" : "angular"];
    for (const k of ["velocity", "effort"]) {
      if (k in patch)
        set(ensure(j, "limit"), k, finite(patch[k], k, true), name);
      else if (
        family?.[k] !== undefined &&
        !first(j, "limit")?.hasAttribute(k) &&
        (!bounded(type) ||
          (first(j, "limit")?.hasAttribute("lower") &&
            first(j, "limit")?.hasAttribute("upper")))
      )
        set(ensure(j, "limit"), k, family[k], name);
    }
  }
  for (const [name, link] of links) {
    const visual = children(link, "visual");
    if (plan.collision && visual.length && !first(link, "collision")) {
      for (const n of visual) {
        const node = doc.createElement("collision");
        for (const tag of ["origin", "geometry"])
          if (first(n, tag)) node.appendChild(first(n, tag).cloneNode(true));
        link.appendChild(node);
      }
      changes.push({
        name,
        field: "collision",
        before: null,
        after: visual.length + " × visual",
      });
    }
    const inertial = first(link, "inertial"),
      mass = scalar(first(inertial, "mass"), "value");
    if (
      masses.has(name) ||
      (plan.inertia &&
        mass > 0 &&
        !first(inertial, "inertia") &&
        bounds.has(name))
    ) {
      const kg = masses.has(name)
        ? finite(masses.get(name).kg, "kg", true)
        : mass;
      const result = setLinkMass(link, kg, bounds.get(name));
      changes.push({
        name,
        field: "mass / inertia",
        before: mass,
        after: kg + " kg · " + result.source,
      });
    }
  }
  const validation = validateUrdf(doc);
  if (validation.errors.length) throw Error(validation.errors.join(" · "));
  if (plan.preserveAssembly) {
    // Preserve model geometry at q=0 for CAD parts exported in one coordinate
    // system. A new link frame must not apply the mounting offset twice.
    const before = zeroFrames(source),
      after = zeroFrames(doc);
    const format = (v) =>
      v
        .map((x) => (Math.abs(x) < 1e-13 ? 0 : Number(x.toPrecision(14))))
        .join(" ");
    for (const [name, link] of links) {
      const delta = after.get(name).clone().invert().multiply(before.get(name));
      if (
        delta.elements.every(
          (v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-13,
        )
      )
        continue;
      for (const tag of ["visual", "collision", "inertial"]) {
        for (const [i, element] of children(link, tag).entries()) {
          const matrix = delta.clone().multiply(frameOf(element));
          const rotation = new Euler().setFromRotationMatrix(matrix, "ZYX");
          const translation = new Vector3().setFromMatrixPosition(matrix);
          const origin = ensure(element, "origin");
          const field = tag + "[" + i + "].origin.";
          set(
            origin,
            "xyz",
            format(translation.toArray()),
            name,
            field + "xyz",
          );
          set(
            origin,
            "rpy",
            format([rotation.x, rotation.y, rotation.z]),
            name,
            field + "rpy",
          );
        }
      }
    }
    const checked = validateUrdf(doc);
    if (checked.errors.length) throw Error(checked.errors.join(" · "));
    return { doc, changes, validation: checked };
  }
  return { doc, changes, validation };
}

export function sampleBases(count) {
  const values = [];
  for (let n = 2; values.length < count; n++) {
    let prime = true;
    for (const d of values) {
      if (d * d > n) break;
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) values.push(n);
  }
  return values;
}
export function scanCandidate({ lower, upper, current, step }) {
  // Never erode an unblocked mechanical stop. Inset only a sampled collision edge.
  const lo = lower.blocked
    ? Math.min(current, lower.value + step)
    : lower.value;
  const hi = upper.blocked
    ? Math.max(current, upper.value - step)
    : upper.value;
  if (
    ![lo, hi, current, step].every(Number.isFinite) ||
    lo > current ||
    hi < current ||
    hi - lo <= 1e-10
  )
    return null;
  return { lower: lo, upper: hi };
}
