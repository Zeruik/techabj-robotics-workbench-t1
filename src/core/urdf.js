/** URDF document operations. These functions never read files or fetch mesh URLs. */
const elements = (node, tag) =>
  Array.from(node?.childNodes || []).filter(
    (child) => child.nodeType === 1 && (!tag || child.tagName === tag),
  );
const first = (node, tag) => elements(node, tag)[0];
const descendants = (node, tag) =>
  Array.from(node?.getElementsByTagName(tag) || []);
const number = (value) =>
  value != null &&
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(
    String(value).trim(),
  ) &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;
const vector = (value, length = 3) => {
  const parts = String(value ?? "")
    .trim()
    .split(/\s+/);
  return parts.length === length && parts.every((part) => number(part) !== null)
    ? parts.map(Number)
    : null;
};
const inertiaKeys = ["ixx", "ixy", "ixz", "iyy", "iyz", "izz"];
const determinant = ([xx, xy, xz, yy, yz, zz]) =>
  xx * (yy * zz - yz * yz) -
  xy * (xy * zz - yz * xz) +
  xz * (xy * yz - yy * xz);
const inertiaValues = (element) =>
  element ? inertiaKeys.map((key) => number(element.getAttribute(key))) : null;
const positiveInertia = (values) =>
  values &&
  values.every((value) => value !== null) &&
  values[0] > 0 &&
  values[3] > 0 &&
  values[5] > 0 &&
  values[0] * values[3] - values[1] ** 2 > 0 &&
  determinant(values) > 0;

/** Validate before passing a model to a recursive scene loader. Counts include only robot children. */
export function validateUrdf(doc) {
  const errors = [],
    warnings = [];
  const root = doc?.documentElement;
  const links = elements(root, "link"),
    joints = elements(root, "joint");
  const result = {
    errors,
    warnings,
    links: links.length,
    joints: joints.length,
  };
  if (!root || root.tagName !== "robot") {
    errors.push("根元素需要是 <robot>");
    return result;
  }
  if (descendants(doc, "parsererror").length) errors.push("XML 格式错误");
  if (doc.doctype) errors.push("不支持包含 DOCTYPE 或外部实体的 URDF");
  if (!root.getAttribute("name")?.trim()) warnings.push("robot 缺少名称");
  if (!links.length) errors.push("模型中没有 link");
  const linkByName = new Map(),
    jointByName = new Map();
  function index(nodes, type, target) {
    for (const node of nodes) {
      const name = node.getAttribute("name");
      if (!name?.trim()) errors.push(`${type} 缺少名称`);
      else if (target.has(name)) errors.push(`${type} 名称重复：${name}`);
      else target.set(name, node);
      if (name && /\s/.test(name))
        warnings.push(`${type} 名称含空白，可能影响 ROS 兼容性：${name}`);
    }
  }
  index(links, "Link", linkByName);
  index(joints, "关节", jointByName);
  const children = new Map(
    links.map((link) => [link.getAttribute("name"), []]),
  );
  const incoming = new Map();
  function scalar(
    node,
    attr,
    label,
    { positive = false, nonnegative = false } = {},
  ) {
    const value = number(node?.getAttribute(attr));
    if (
      value === null ||
      (positive && value <= 0) ||
      (nonnegative && value < 0)
    )
      errors.push(
        `${label} 必须是${positive ? "正数" : nonnegative ? "非负有限数" : "有限数"}`,
      );
    return value;
  }
  const originParents = [
    ...joints,
    ...links.flatMap((link) => [
      ...elements(link, "visual"),
      ...elements(link, "collision"),
      ...elements(link, "inertial"),
    ]),
  ];
  for (const origin of originParents.flatMap((parent) =>
    elements(parent, "origin"),
  )) {
    for (const attr of ["xyz", "rpy"])
      if (origin.hasAttribute(attr) && !vector(origin.getAttribute(attr)))
        errors.push(`origin ${attr} 需要 3 个有限数`);
  }
  for (const joint of joints) {
    const name = joint.getAttribute("name") || "(未命名关节)",
      type = joint.getAttribute("type");
    if (
      ![
        "fixed",
        "revolute",
        "continuous",
        "prismatic",
        "floating",
        "planar",
      ].includes(type)
    )
      errors.push(`${name} 的关节类型无效：${type || "未设置"}`);
    if (["floating", "planar"].includes(type))
      warnings.push(`${name} 为 ${type}，当前自动活动范围分析不支持该类型`);
    const parent = first(joint, "parent")?.getAttribute("link"),
      child = first(joint, "child")?.getAttribute("link");
    for (const [side, link] of [
      ["parent", parent],
      ["child", child],
    ]) {
      if (elements(joint, side).length !== 1)
        errors.push(`${name} 需要且只能有一个 ${side}`);
      if (!linkByName.has(link))
        errors.push(`${name} 引用了不存在的 ${side} link：${link || "(空)"}`);
    }
    if (parent && parent === child)
      errors.push(`${name} 的 parent 和 child 不能相同`);
    if (linkByName.has(parent) && linkByName.has(child)) {
      children.get(parent).push(child);
      if (incoming.has(child)) errors.push(`Link ${child} 有多个父关节`);
      incoming.set(child, name);
    }
    const axis = first(joint, "axis");
    if (axis && !["fixed", "floating"].includes(type)) {
      const values = vector(axis.getAttribute("xyz"));
      if (!values || Math.hypot(...values) <= 1e-12)
        errors.push(`${name} 的旋转/平移轴需要非零的 3 个有限数`);
    }
    const limit = first(joint, "limit");
    if (["revolute", "prismatic"].includes(type)) {
      if (!limit) warnings.push(`${name} 缺少 limit，导出运行前需补全`);
      else {
        const bound = (key) => {
          if (limit.hasAttribute(key))
            return scalar(limit, key, name + " limit." + key);
          warnings.push(name + " 缺少 limit." + key + "，补齐前跳过扫描");
          return null;
        };
        const lower = bound("lower"),
          upper = bound("upper");
        if (lower !== null && upper !== null && lower > upper)
          errors.push(`${name} 的 lower 不能大于 upper`);
      }
    }
    if (limit)
      for (const attr of ["velocity", "effort"]) {
        if (limit.hasAttribute(attr))
          scalar(limit, attr, `${name} limit.${attr}`, { nonnegative: true });
        else if (type !== "fixed")
          warnings.push(`${name} 未设置 ${attr}，仿真或控制器可能需要此字段`);
      }
    const dynamics = first(joint, "dynamics");
    if (dynamics)
      for (const attr of ["damping", "friction"])
        if (dynamics.hasAttribute(attr))
          scalar(dynamics, attr, `${name} dynamics.${attr}`, {
            nonnegative: true,
          });
  }
  // Kahn's algorithm detects cycles without risking recursive-stack overflow.
  const indegrees = new Map([...linkByName.keys()].map((name) => [name, 0]));
  for (const values of children.values())
    for (const child of values) indegrees.set(child, indegrees.get(child) + 1);
  const roots = [...indegrees]
    .filter(([, count]) => count === 0)
    .map(([name]) => name);
  if (links.length && roots.length !== 1)
    errors.push(`URDF 需要一个根 Link，当前为 ${roots.length} 个`);
  const queue = [...roots];
  for (let i = 0; i < queue.length; i++)
    for (const child of children.get(queue[i]) || []) {
      indegrees.set(child, indegrees.get(child) - 1);
      if (indegrees.get(child) === 0) queue.push(child);
    }
  if (queue.length < linkByName.size) errors.push("Link/关节结构存在环路");
  const mimicTargets = new Map();
  for (const [name, joint] of jointByName) {
    const mimic = first(joint, "mimic");
    if (!mimic) continue;
    const target = mimic.getAttribute("joint");
    if (!jointByName.has(target))
      errors.push(`${name} 的 mimic 引用了不存在的关节：${target}`);
    else {
      mimicTargets.set(name, target);
      const sourceType = joint.getAttribute("type"),
        targetType = jointByName.get(target).getAttribute("type");
      const family = (type) =>
        ["revolute", "continuous"].includes(type) ? "angular" : type;
      if (family(sourceType) !== family(targetType))
        errors.push(`${name} 的 mimic 关节类型不兼容`);
    }
    for (const attr of ["multiplier", "offset"])
      if (mimic.hasAttribute(attr))
        scalar(mimic, attr, `${name} mimic.${attr}`);
  }
  const completed = new Set();
  for (const name of mimicTargets.keys()) {
    const path = new Set();
    let current = name;
    while (mimicTargets.has(current) && !completed.has(current)) {
      if (path.has(current)) {
        errors.push(`mimic 依赖存在环路：${current}`);
        break;
      }
      path.add(current);
      current = mimicTargets.get(current);
    }
    path.forEach((item) => completed.add(item));
  }
  for (const link of links) {
    const name = link.getAttribute("name");
    const inertial = first(link, "inertial");
    if (elements(link, "inertial").length > 1)
      errors.push(`${name} 有多个 inertial`);
    if (inertial) {
      const mass = first(inertial, "mass"),
        tensor = first(inertial, "inertia");
      const fixedFrame =
        jointByName.get(incoming.get(name))?.getAttribute("type") === "fixed";
      const masslessFrame =
        fixedFrame &&
        number(mass?.getAttribute("value")) === 0 &&
        inertiaValues(tensor)?.every((value) => value === 0);
      if (masslessFrame)
        warnings.push(`${name} 为零质量固定坐标系；动力学导出时需与父刚体合并`);
      if (mass && !masslessFrame)
        scalar(mass, "value", `${name} mass`, { positive: true });
      else if (!mass) warnings.push(`${name} inertial 缺少 mass`);
      if (tensor && !masslessFrame) {
        const values = inertiaValues(tensor);
        if (!positiveInertia(values))
          errors.push(`${name} 的惯性张量需要有限、对称正定的数值`);
        else {
          const [xx, xy, xz, yy, yz, zz] = values,
            halfTrace = (xx + yy + zz) / 2;
          const covariance = [
            halfTrace - xx,
            -xy,
            -xz,
            halfTrace - yy,
            -yz,
            halfTrace - zz,
          ];
          const s = Math.max(xx, yy, zz),
            tolerance = s * 1e-6;
          if (
            [covariance[0], covariance[3], covariance[5]].some(
              (value) => value < -tolerance,
            ) ||
            covariance[0] * covariance[3] - covariance[1] ** 2 <
              -s * tolerance ||
            covariance[0] * covariance[5] - covariance[2] ** 2 <
              -s * tolerance ||
            covariance[3] * covariance[5] - covariance[4] ** 2 <
              -s * tolerance ||
            determinant(covariance) < -s * s * tolerance
          )
            warnings.push(`${name} 的惯性张量不满足刚体主惯量三角关系，请复核`);
        }
      } else if (!tensor) warnings.push(`${name} inertial 缺少 inertia`);
    }
    for (const shape of [
      ...elements(link, "visual"),
      ...elements(link, "collision"),
    ]) {
      const geometry = first(shape, "geometry"),
        primitives = elements(geometry);
      if (elements(shape, "geometry").length !== 1 || primitives.length !== 1) {
        errors.push(
          `${name} ${shape.tagName} 需要一个 geometry 和一个几何形状`,
        );
        continue;
      }
      const primitive = primitives[0];
      if (primitive.tagName === "box") {
        const size = vector(primitive.getAttribute("size"));
        if (!size || size.some((value) => value <= 0))
          errors.push(`${name} box.size 需要 3 个正数`);
      } else if (primitive.tagName === "sphere")
        scalar(primitive, "radius", `${name} sphere.radius`, {
          positive: true,
        });
      else if (primitive.tagName === "cylinder")
        for (const attr of ["radius", "length"])
          scalar(primitive, attr, `${name} cylinder.${attr}`, {
            positive: true,
          });
      else if (primitive.tagName === "mesh") {
        if (!primitive.getAttribute("filename")?.trim())
          errors.push(`${name} mesh 缺少 filename`);
        if (primitive.hasAttribute("scale")) {
          const scale = vector(primitive.getAttribute("scale"));
          if (!scale || scale.some((value) => value === 0))
            errors.push(`${name} mesh.scale 需要 3 个非零有限数`);
        }
      } else errors.push(`${name} 不支持的几何类型：${primitive.tagName}`);
    }
  }
  return result;
}

/** Rename core URDF references plus standard Gazebo, SRDF and sensor link references. */
export function renameLinkInDocument(doc, oldName, rawName) {
  const newName = String(rawName).trim();
  if (!/^[\p{L}_][\p{L}\p{N}_.-]*$/u.test(newName))
    throw new Error(
      "名称需要以字母或下划线开头，只能包含字母、数字、下划线、点或横杠",
    );
  const links = elements(doc.documentElement, "link");
  const link = links.find(
    (element) => element.getAttribute("name") === oldName,
  );
  if (!link) throw new Error(`找不到 Link：${oldName}`);
  if (newName === oldName) return { name: newName, updatedReferences: 0 };
  if (links.some((element) => element.getAttribute("name") === newName))
    throw new Error("该 Link 名称已存在");
  let updatedReferences = 0;
  const attributeNames = new Map([
    ["parent", ["link"]],
    ["child", ["link"]],
    ["gazebo", ["reference"]],
    ["disable_collisions", ["link1", "link2"]],
    ["chain", ["base_link", "tip_link"]],
    ["virtual_joint", ["child_link"]],
    ["end_effector", ["parent_link"]],
    ["frame", ["link", "attached_to"]],
    ["link", ["name"]],
  ]);
  // Plugin parameter schemas are open-ended. Only exact values of known link fields are changed.
  const textNames = new Set([
    "bodyName",
    "body_name",
    "frameName",
    "frame_name",
    "linkName",
    "link_name",
    "robotBaseFrame",
    "baseLink",
    "base_link",
    "tipLink",
    "tip_link",
  ]);
  for (const element of descendants(doc.documentElement, "*")) {
    for (const attr of attributeNames.get(element.tagName) || [])
      if (element.getAttribute(attr) === oldName) {
        element.setAttribute(attr, newName);
        updatedReferences++;
      }
    if (
      textNames.has(element.tagName) &&
      !elements(element).length &&
      element.textContent.trim() === oldName
    ) {
      element.textContent = newName;
      updatedReferences++;
    }
  }
  return { name: newName, updatedReferences };
}

/** Change mass while preserving center/orientation and scaling an existing valid tensor. */
export function setLinkMass(link, mass, bounds) {
  if (!Number.isFinite(mass) || mass <= 0) throw new Error("质量必须为正数");
  const existing = first(link, "inertial"),
    oldMass = number(first(existing, "mass")?.getAttribute("value"));
  const oldTensor = inertiaValues(first(existing, "inertia"));
  const scale = oldMass !== null && oldMass > 0 && positiveInertia(oldTensor);
  let tensor, source;
  if (scale) {
    tensor = oldTensor.map((value) => (value * mass) / oldMass);
    source = "scaled";
  } else {
    const size = bounds?.size,
      center = bounds?.center;
    if (
      !Array.isArray(size) ||
      size.length !== 3 ||
      size.some((value) => !Number.isFinite(value) || value <= 0) ||
      !Array.isArray(center) ||
      center.length !== 3 ||
      center.some((value) => !Number.isFinite(value))
    )
      throw new Error(
        "没有有效的原始惯量，需要在 Link 坐标系下提供有限的包围盒尺寸和中心",
      );
    const [x, y, z] = size;
    tensor = [
      (mass * (y * y + z * z)) / 12,
      0,
      0,
      (mass * (x * x + z * z)) / 12,
      0,
      (mass * (x * x + y * y)) / 12,
    ];
    source = "box-estimate";
  }
  if (!tensor.every(Number.isFinite) || !positiveInertia(tensor))
    throw new Error("计算出的惯量超出可表示的有限正定范围");
  const doc = link.ownerDocument;
  const ensure = (parent, tag) => {
    let child = first(parent, tag);
    if (!child) {
      child = doc.createElement(tag);
      parent.appendChild(child);
    }
    return child;
  };
  const inertial = ensure(link, "inertial");
  const origin = ensure(inertial, "origin");
  if (source === "box-estimate") {
    origin.setAttribute("xyz", bounds.center.join(" "));
    origin.setAttribute("rpy", "0 0 0");
  } else {
    if (!origin.hasAttribute("xyz")) origin.setAttribute("xyz", "0 0 0");
    if (!origin.hasAttribute("rpy")) origin.setAttribute("rpy", "0 0 0");
  }
  ensure(inertial, "mass").setAttribute("value", String(mass));
  const inertia = ensure(inertial, "inertia");
  inertiaKeys.forEach((key, i) => inertia.setAttribute(key, String(tensor[i])));
  return { source, mass };
}

/**
 * Check welded edge topology and winding before using signed triangle volume.
 * This does not prove absence of self-intersections or overlapping closed shells.
 */
export function inspectGeometryVolume(geometry) {
  const positions = geometry?.attributes?.position,
    index = geometry?.index;
  const count = index ? index.count : positions?.count || 0,
    triangles = Math.floor(count / 3);
  const failure = (reason) => ({
    volume: 0,
    suitable: false,
    reason,
    triangles,
  });
  if (!positions || count < 12 || count % 3)
    return failure("几何数据不足以构成封闭体");
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.count; i++) {
    const xyz = [positions.getX(i), positions.getY(i), positions.getZ(i)];
    if (!xyz.every(Number.isFinite)) return failure("网格包含非有限坐标");
    xyz.forEach((value, axis) => {
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    });
  }
  const size = Math.max(...max.map((value, axis) => value - min[axis]));
  if (!(size > 0) || !Number.isFinite(size)) return failure("网格尺寸无效");
  const tolerance = size * 1e-7,
    offset = min.map((value, axis) => (value + max[axis]) / 2);
  const vertexIds = new Map(),
    mapped = new Array(positions.count),
    edges = new Map();
  let id = 0;
  for (let i = 0; i < positions.count; i++) {
    const key = [positions.getX(i), positions.getY(i), positions.getZ(i)]
      .map((value, axis) => Math.round((value - min[axis]) / tolerance))
      .join(",");
    if (!vertexIds.has(key)) vertexIds.set(key, id++);
    mapped[i] = vertexIds.get(key);
  }
  const parents = Array.from({ length: id }, (_, i) => i),
    vertexVolumes = new Float64Array(id);
  const find = (start) => {
    let current = start;
    while (parents[current] !== current) {
      parents[current] = parents[parents[current]];
      current = parents[current];
    }
    return current;
  };
  for (let i = 0; i < count; i += 3) {
    const ids = [0, 1, 2].map((delta) =>
      index ? index.getX(i + delta) : i + delta,
    );
    if (
      ids.some(
        (value) =>
          !Number.isInteger(value) || value < 0 || value >= positions.count,
      )
    )
      return failure("网格索引越界");
    const welded = ids.map((value) => mapped[value]);
    if (new Set(welded).size !== 3) continue; // Pole triangles in UV spheres can collapse to zero area.
    const p = ids.map((value) =>
      [positions.getX(value), positions.getY(value), positions.getZ(value)].map(
        (v, axis) => v - offset[axis],
      ),
    );
    const [a, b, c] = p;
    const cross = [
      b[1] * c[2] - b[2] * c[1],
      b[2] * c[0] - b[0] * c[2],
      b[0] * c[1] - b[1] * c[0],
    ];
    vertexVolumes[welded[0]] +=
      (a[0] * cross[0] + a[1] * cross[1] + a[2] * cross[2]) / 6;
    parents[find(welded[1])] = find(welded[0]);
    parents[find(welded[2])] = find(welded[0]);
    for (let e = 0; e < 3; e++) {
      const from = welded[e],
        to = welded[(e + 1) % 3],
        key = from < to ? `${from}:${to}` : `${to}:${from}`;
      const edge = edges.get(key) || { count: 0, direction: 0 };
      edge.count++;
      edge.direction += from < to ? 1 : -1;
      edges.set(key, edge);
    }
  }
  if ([...edges.values()].some((edge) => edge.count !== 2))
    return failure("网格未封闭或含非流形边");
  if ([...edges.values()].some((edge) => edge.direction !== 0))
    return failure("网格面方向不一致");
  const componentVolumes = new Map();
  for (let i = 0; i < id; i++) {
    const root = find(i);
    componentVolumes.set(
      root,
      (componentVolumes.get(root) || 0) + vertexVolumes[i],
    );
  }
  const components = [...componentVolumes.values()].filter(
    (value) => Math.abs(value) > size ** 3 * 1e-12,
  );
  if (
    components.some((value) => value > 0) &&
    components.some((value) => value < 0)
  )
    return failure("多个封闭壳体方向相反，无法区分空腔与反面壳体");
  const volume = Math.abs(components.reduce((sum, value) => sum + value, 0));
  if (!Number.isFinite(volume) || volume <= size ** 3 * 1e-12)
    return failure("网格体积为零或小于计算精度");
  return { volume, suitable: true, reason: "", triangles };
}
