// Snapshot just the kinematic chain and collision meshes. Render materials,
// textures and DOM nodes stay in the viewer. The worker owns the sampled pose.
export function scanInput(robot, doc, joints, limits, targets, count) {
  const links = new Map(
    Object.entries(robot.links).map(([name, obj]) => [obj, name]),
  );
  const names = new Map(
    Object.entries(robot.joints).map(([name, obj]) => [obj, name]),
  );
  const buffers = [];
  const geometryIds = new Map();
  const meshes = [];
  function geometry(g) {
    if (geometryIds.has(g)) return geometryIds.get(g);
    const pos = g.attributes.position;
    const xyz = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      xyz[3 * i] = pos.getX(i);
      xyz[3 * i + 1] = pos.getY(i);
      xyz[3 * i + 2] = pos.getZ(i);
    }
    const index = g.index?.array.slice();
    const id = meshes.push({ xyz, index }) - 1;
    buffers.push(xyz.buffer);
    if (index) buffers.push(index.buffer);
    geometryIds.set(g, id);
    return id;
  }
  function node(x, inside = false) {
    const collision = inside || !!x.isURDFCollider;
    return {
      link: links.get(x),
      joint: names.get(x),
      collider: x.isURDFCollider ? x.urdfName || "" : null,
      geometry:
        collision && x.isMesh && x.geometry?.attributes.position
          ? geometry(x.geometry)
          : null,
      p: x.position.toArray(),
      q: x.quaternion.toArray(),
      s: x.scale.toArray(),
      state: x.isURDFJoint
        ? {
            type: x.jointType,
            value: x.jointValue,
            axis: x.axis?.toArray(),
            limit: x.limit,
            origin: x.origPosition?.toArray(),
            rotation: x.origQuaternion?.toArray(),
            mimic: x.mimicJoint,
            offset: x.offset,
            multiplier: x.multiplier,
            ignore: x.ignoreLimits,
          }
        : null,
      children: x.children
        .filter(
          (c) => collision || c.isURDFJoint || c.isURDFLink || c.isURDFCollider,
        )
        .map((c) => node(c, collision)),
    };
  }
  const tree = node(robot);
  const edges = Array.from(doc.documentElement.children)
    .filter((n) => n.tagName === "joint")
    .map((n) => [
      n.getAttribute("type"),
      n.querySelector("parent").getAttribute("link"),
      n.querySelector("child").getAttribute("link"),
    ]);
  return {
    payload: {
      tree,
      meshes,
      edges,
      targets,
      count,
      axes: joints.map((d, i) => ({
        name: names.get(d.live),
        lower: limits[i].lower,
        upper: limits[i].upper,
      })),
    },
    buffers,
  };
}

export function startScan(input, progress) {
  let worker, finish, timer;
  const done = new Promise((resolve, reject) => {
    worker = new Worker(new URL("./workspace.worker.js", import.meta.url), {
      type: "module",
    });
    finish = () => resolve(null);
    timer = setTimeout(
      () => reject(Error("Analysis worker did not respond")),
      30000,
    );
    worker.onmessage = ({ data }) => {
      if (data.error) reject(new Error(data.error));
      else if (data.progress) progress(data.progress);
      else resolve(data.result);
    };
    worker.onerror = (e) => {
      e.preventDefault();
      reject(Error(e.message || "Worker unavailable"));
    };
    worker.postMessage(input.payload, input.buffers);
  }).finally(() => {
    clearTimeout(timer);
    worker?.terminate();
  });
  return {
    done,
    cancel() {
      worker?.terminate();
      finish?.();
    },
  };
}
