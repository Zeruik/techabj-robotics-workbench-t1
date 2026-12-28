import { Box3, DoubleSide, Matrix4, Ray, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";

// Surface intersection alone misses a small solid entirely inside another solid.
// These non-axis-aligned rays reduce edge/vertex coincidences in the supplemental
// odd/even containment test. This is a pose test, not continuous collision proof.
const DIRECTIONS = [
  new Vector3(1, 0.3713907, 0.6947466).normalize(),
  new Vector3(0.2179861, 1, 0.543689).normalize(),
  new Vector3(0.6242717, 0.1937183, 1).normalize(),
];

function directChildren(node, tag) {
  return [...(node?.children || [])].filter((child) => child.tagName === tag);
}

function topology(robot, doc) {
  const names = Object.keys(robot?.links || {});
  const parent = new Map(names.map((name) => [name, name]));
  const find = (name) => {
    if (!parent.has(name)) return name;
    let root = name;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(name) !== name) {
      const next = parent.get(name);
      parent.set(name, root);
      name = next;
    }
    return root;
  };
  const joints = doc?.edges || directChildren(doc?.documentElement || doc, "joint").map(joint=>[
    joint.getAttribute("type"),
    directChildren(joint, "parent")[0]?.getAttribute("link"),
    directChildren(joint, "child")[0]?.getAttribute("link")
  ]);
  const adjacent = new Set();
  for (const [type,a,b] of joints) {
    if (!parent.has(a) || !parent.has(b)) continue;
    adjacent.add(JSON.stringify([a, b]));
    adjacent.add(JSON.stringify([b, a]));
    if (type === "fixed") parent.set(find(b), find(a));
  }
  return {
    clusters: new Map(names.map((name) => [name, find(name)])),
    adjacent,
  };
}

/** Weld position seams only for topology analysis; collision triangles stay intact. */
function analyzeGeometry(geometry) {
  const position = geometry.attributes.position;
  const index = geometry.index;
  const count = index?.count ?? position.count;
  if (count % 3 !== 0)
    throw new Error("Collision geometry must contain complete triangles.");
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  if (
    bounds.isEmpty() ||
    ![...bounds.min, ...bounds.max].every(Number.isFinite)
  ) {
    throw new Error(
      "Collision geometry contains empty or non-finite coordinates.",
    );
  }
  const scale = bounds.getSize(new Vector3()).length();
  const tolerance = Math.max(scale * 1e-7, 1e-12);
  const weldMap = new Map();
  const welded = new Uint32Array(position.count);
  const representatives = [];
  for (let i = 0; i < position.count; i++) {
    const xyz = [position.getX(i), position.getY(i), position.getZ(i)];
    if (!xyz.every(Number.isFinite))
      throw new Error("Collision geometry contains non-finite coordinates.");
    const key = xyz
      .map((v, axis) =>
        Math.round((v - bounds.min.getComponent(axis)) / tolerance),
      )
      .join(",");
    if (!weldMap.has(key)) {
      weldMap.set(key, representatives.length);
      representatives.push(new Vector3(...xyz));
    }
    welded[i] = weldMap.get(key);
  }
  const parents = representatives.map((_, i) => i);
  const find = (id) => {
    while (parents[id] !== id) {
      parents[id] = parents[parents[id]];
      id = parents[id];
    }
    return id;
  };
  const edges = new Map();
  const usedVertices = new Set();
  let triangleCount = 0;
  for (let i = 0; i < count; i += 3) {
    const indices = [0, 1, 2].map((offset) =>
      index ? index.getX(i + offset) : i + offset,
    );
    if (
      !indices.every(
        (id) => Number.isInteger(id) && id >= 0 && id < position.count,
      )
    ) {
      throw new Error("Collision geometry contains an invalid vertex index.");
    }
    const ids = indices.map((id) => welded[id]);
    if (new Set(ids).size < 3) continue; // Sphere poles and collapsed seam triangles.
    triangleCount++;
    ids.forEach((id) => usedVertices.add(id));
    parents[find(ids[1])] = find(ids[0]);
    parents[find(ids[2])] = find(ids[0]);
    for (let j = 0; j < 3; j++) {
      const a = ids[j],
        b = ids[(j + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) || 0) + 1);
    }
  }
  const componentVertices = new Map();
  usedVertices.forEach((id) =>
    componentVertices.set(find(id), representatives[id]),
  );
  return {
    closed:
      triangleCount > 0 && [...edges.values()].every((value) => value === 2),
    componentPoints: [...componentVertices.values()],
    tolerance,
  };
}

function isInside(point, prepared) {
  if (!prepared.closed || !prepared.geometry.boundingBox.containsPoint(point))
    return false;
  let votes = 0;
  for (const direction of DIRECTIONS) {
    const hits = prepared.bvh.raycast(new Ray(point, direction), DoubleSide);
    const distances = hits.map((hit) => hit.distance).sort((a, b) => a - b);
    let crossings = 0,
      previous = -Infinity;
    for (const distance of distances) {
      if (distance <= prepared.tolerance) return true;
      // A shared triangle edge must count as one surface crossing.
      if (distance - previous > prepared.tolerance) crossings++;
      previous = distance;
    }
    if (crossings % 2 === 1) votes++;
  }
  return votes >= 2;
}

/**
 * Create a pose collision detector for a fully loaded URDF robot.
 *
 * Call invalidate() after adding/replacing geometry or editing link topology.
 * Joint poses, visibility, opacity and material changes need no invalidation.
 * Only collision geometry is considered. Same rigid bodies and directly joined
 * links are excluded by default; this exclusion is NOT extended to neighboring
 * fixed attachments (an obstacle attached to a base must still block its arm).
 * Open meshes support surface intersections, but cannot establish solid inside.
 * dispose() releases only private geometry; it never disposes the robot's meshes.
 */
export function createCollisionEngine(
  robot,
  robotDoc,
  { ignoreAdjacent = true } = {},
) {
  let dirty = true,
    disposed = false,
    colliders = [],
    pairs = [];
  let preparedByGeometry = new Map();
  let diagnostics = { colliderCount: 0, pairCount: 0, warnings: [] };
  const relative = new Matrix4();
  const inverse = new Matrix4();
  const point = new Vector3();

  function release() {
    for (const entry of preparedByGeometry.values()) entry.geometry.dispose();
    preparedByGeometry.clear();
    colliders = [];
    pairs = [];
  }

  function rebuild() {
    release();
    const { clusters, adjacent } = topology(robot, robotDoc);
    const warnings = [];
    for (const [linkName, link] of Object.entries(robot?.links || {})) {
      const roots = link.children.filter((child) => child.isURDFCollider);
      roots.forEach((root, colliderIndex) => {
        root.traverse((mesh) => {
          if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return;
          let prepared = preparedByGeometry.get(mesh.geometry);
          if (!prepared) {
            // BVH preparation must not reorder live/rendered geometry indices.
            const geometry = mesh.geometry.clone();
            geometry.clearGroups();
            geometry.setDrawRange(0, Infinity);
            try {
              const analysis = analyzeGeometry(geometry);
              const bvh = new MeshBVH(geometry, { indirect: true });
              geometry.boundsTree = bvh;
              prepared = { geometry, bvh, ...analysis };
            } catch (error) {
              geometry.dispose();
              throw error;
            }
            preparedByGeometry.set(mesh.geometry, prepared);
          }
          const name =
            root.urdfName || `${linkName}_collision_${colliderIndex}`;
          if (!prepared.closed)
            warnings.push({
              code: "OPEN_COLLISION_MESH",
              link: linkName,
              name,
            });
          colliders.push({
            name,
            link: linkName,
            mesh,
            prepared,
            box: new Box3(),
          });
        });
      });
    }
    for (let i = 0; i < colliders.length; i++) {
      for (let j = i + 1; j < colliders.length; j++) {
        const a = colliders[i],
          b = colliders[j];
        if (clusters.get(a.link) === clusters.get(b.link)) continue;
        if (ignoreAdjacent && adjacent.has(JSON.stringify([a.link, b.link])))
          continue;
        pairs.push([a, b]);
      }
    }
    diagnostics = {
      colliderCount: colliders.length,
      pairCount: pairs.length,
      warnings,
    };
    dirty = false;
  }

  function ensureReady() {
    if (disposed) throw new Error("Collision engine has been disposed.");
    if (dirty) rebuild();
  }

  function containsAny(a, b) {
    if (!a.prepared.closed) return false;
    relative.copy(a.mesh.matrixWorld).invert().multiply(b.mesh.matrixWorld);
    return b.prepared.componentPoints.some((vertex) =>
      isInside(point.copy(vertex).applyMatrix4(relative), a.prepared),
    );
  }

  return {
    findCollision() {
      ensureReady();
      robot?.updateWorldMatrix(true, true);
      for (const collider of colliders) {
        const matrix = collider.mesh.matrixWorld;
        if (
          !matrix.elements.every(Number.isFinite) ||
          Math.abs(matrix.determinant()) < 1e-18
        ) {
          throw new Error(`Invalid collision transform: ${collider.link}`);
        }
        collider.box
          .copy(collider.prepared.geometry.boundingBox)
          .applyMatrix4(matrix);
      }
      for (const [a, b] of pairs) {
        if (!a.box.intersectsBox(b.box)) continue;
        inverse.copy(a.mesh.matrixWorld).invert();
        relative.multiplyMatrices(inverse, b.mesh.matrixWorld);
        let type = null;
        if (a.prepared.bvh.intersectsGeometry(b.prepared.geometry, relative))
          type = "surface";
        else if (containsAny(a, b) || containsAny(b, a)) type = "containment";
        if (type)
          return { a: a.name, b: b.name, linkA: a.link, linkB: b.link, type };
      }
      return null;
    },
    hasGeometry() {
      ensureReady();
      return colliders.length > 0;
    },
    getDiagnostics() {
      ensureReady();
      return {
        ...diagnostics,
        warnings: diagnostics.warnings.map((warning) => ({ ...warning })),
      };
    },
    invalidate() {
      if (disposed) throw new Error("Collision engine has been disposed.");
      dirty = true;
    },
    dispose() {
      release();
      disposed = true;
    },
  };
}
