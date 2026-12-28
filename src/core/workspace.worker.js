import {
  BufferGeometry,
  BufferAttribute,
  Group,
  Mesh,
  Vector3,
  Quaternion,
  Euler,
} from "three";
import { URDFJoint, URDFMimicJoint } from "urdf-loader/src/URDFClasses.js";
import { createCollisionEngine } from "./collision.js";
import { sampleBases } from "./configuration.js";

function sample(index, base) {
  let f = 1,
    r = 0;
  while (index > 0) {
    f /= base;
    r += f * (index % base);
    index = Math.floor(index / base);
  }
  return r;
}

function analyze({ tree, meshes, edges, targets, axes, count }) {
  const links = Object.create(null),
    joints = Object.create(null);
  const geometries = meshes.map(({ xyz, index }) => {
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(xyz, 3));
    if (index) g.setIndex(new BufferAttribute(index, 1));
    return g;
  });
  function restore(n) {
    const state = n.state;
    const obj = state
      ? state.mimic
        ? new URDFMimicJoint()
        : new URDFJoint()
      : n.geometry !== null
        ? new Mesh(geometries[n.geometry])
        : new Group();
    obj.position.fromArray(n.p);
    obj.quaternion.fromArray(n.q);
    obj.scale.fromArray(n.s);
    if (n.link != null) links[n.link] = obj;
    if (n.collider !== null) {
      obj.isURDFCollider = true;
      obj.urdfName = n.collider;
    }
    if (state) {
      joints[n.joint] = obj;
      obj.jointType = state.type;
      obj.limit = state.limit;
      obj.ignoreLimits = state.ignore;
      obj.jointValue = state.value;
      if (state.axis) obj.axis.fromArray(state.axis);
      if (state.origin)
        obj.origPosition = new Vector3().fromArray(state.origin);
      if (state.rotation)
        obj.origQuaternion = new Quaternion().fromArray(state.rotation);
      if (state.mimic)
        Object.assign(obj, {
          mimicJoint: state.mimic,
          offset: state.offset,
          multiplier: state.multiplier,
        });
    }
    for (const child of n.children) obj.add(restore(child));
    return obj;
  }
  const robot = restore(tree);
  robot.links = links;
  for (const joint of Object.values(joints))
    if (joint.mimicJoint) joints[joint.mimicJoint].mimicJoints.push(joint);
  const collision = createCollisionEngine(robot, { edges });
  const ranges = targets.map((name) => ({
    name,
    spans: Array.from({ length: 6 }, () => [Infinity, -Infinity]),
  }));
  const pos = new Vector3(),
    orientation = new Quaternion(),
    angles = new Euler(),
    contacts = new Map();
  const primes = sampleBases(axes.length);
  let safeCount = 0;
  for (let i = 1; i <= count; i++) {
    axes.forEach(({ name, lower, upper }, k) =>
      joints[name].setJointValue(
        lower + sample(i, primes[k]) * (upper - lower),
      ),
    );
    robot.updateMatrixWorld(true);
    const hit = collision.findCollision();
    if (hit) {
      const { linkA, linkB, type } = hit,
        key = JSON.stringify([linkA, linkB, type]);
      if (!contacts.has(key))
        contacts.set(key, {
          linkA,
          linkB,
          type,
          count: 0,
          firstSample: i,
          pose: Object.fromEntries(
            Object.entries(joints)
              .filter(([, j]) => j.jointType !== "fixed")
              .map(([k, j]) => [k, [...j.jointValue]]),
          ),
        });
      contacts.get(key).count++;
    } else {
      safeCount++;
      for (const { name, spans } of ranges) {
        links[name].getWorldPosition(pos);
        links[name].getWorldQuaternion(orientation);
        angles.setFromQuaternion(orientation, "ZYX");
        [pos.x, pos.y, pos.z, angles.x, angles.y, angles.z].forEach((v, k) => {
          spans[k][0] = Math.min(spans[k][0], v);
          spans[k][1] = Math.max(spans[k][1], v);
        });
      }
    }
    if (i % 64 === 0) self.postMessage({ progress: i });
  }
  const diagnostics = collision.getDiagnostics();
  collision.dispose();
  return {
    safeCount,
    targets: ranges,
    contacts: [...contacts.values()],
    pairs: diagnostics.pairCount,
    colliders: diagnostics.colliderCount,
  };
}
self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: analyze(data) });
  } catch (e) {
    self.postMessage({ error: e.message });
  }
};
