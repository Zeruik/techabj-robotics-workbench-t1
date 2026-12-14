import test from "node:test";
import assert from "node:assert/strict";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SphereGeometry,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createCollisionEngine } from "../src/core/collision.js";

function node(tagName, attributes = {}, children = []) {
  return {
    tagName,
    children,
    getAttribute: (name) => attributes[name] ?? null,
  };
}

function fixture(specs, joints = []) {
  const robot = new Group();
  robot.links = {};
  for (const [name, geometry, position = [0, 0, 0]] of specs) {
    const link = new Group();
    const collider = new Group();
    collider.isURDFCollider = true;
    collider.urdfName = `${name}_shape`;
    const mesh = new Mesh(geometry, new MeshBasicMaterial());
    collider.add(mesh);
    link.add(collider);
    link.position.fromArray(position);
    robot.links[name] = link;
    robot.add(link);
  }
  const doc = {
    documentElement: node(
      "robot",
      {},
      joints.map(([parent, child, type]) =>
        node("joint", { type }, [
          node("parent", { link: parent }),
          node("child", { link: child }),
        ]),
      ),
    ),
  };
  return { robot, doc, engine: createCollisionEngine(robot, doc) };
}

test("surface overlap and disjoint poses use current transforms, independent of visibility", () => {
  const { robot, engine } = fixture([
    ["a", new BoxGeometry(1, 1, 1)],
    ["b", new BoxGeometry(1, 1, 1), [0.75, 0, 0]],
  ]);
  assert.equal(engine.findCollision().type, "surface");
  robot.links.b.visible = false;
  assert.ok(
    engine.findCollision(),
    "hiding a part must not disable its collision",
  );
  robot.links.b.position.x = 2;
  assert.equal(engine.findCollision(), null);
  robot.links.b.position.x = 0.75;
  assert.equal(engine.findCollision().type, "surface");
  engine.dispose();
});

test("a wholly contained solid collides even though no triangle surfaces intersect", () => {
  const { engine } = fixture([
    ["outer", new BoxGeometry(4, 4, 4)],
    ["inner", new BoxGeometry(0.2, 0.2, 0.2), [0.2, 0.1, 0.3]],
  ]);
  assert.equal(engine.findCollision().type, "containment");
  assert.deepEqual(engine.getDiagnostics().warnings, []);
  engine.dispose();
});

test("containment handles nonuniform scale, sphere seams, reverse order and disconnected components", () => {
  const a = new BoxGeometry(0.2, 0.2, 0.2).toNonIndexed();
  const b = new BoxGeometry(0.2, 0.2, 0.2).toNonIndexed().translate(10, 0, 0);
  const { robot, engine } = fixture([
    ["inner", mergeGeometries([a, b])],
    ["outer", new SphereGeometry(2, 16, 12)],
  ]);
  robot.links.outer.scale.set(2, 1, 0.5);
  assert.equal(engine.findCollision().type, "containment");
  assert.deepEqual(engine.getDiagnostics().warnings, []);
  engine.dispose();
});

test("direct neighbors and fixed bodies are excluded, but a base attachment still blocks its moving arm", () => {
  const { engine, robot, doc } = fixture(
    [
      ["base", new BoxGeometry(0.1, 0.1, 0.1), [0, 0, 5]],
      ["arm", new BoxGeometry(1, 1, 1)],
      ["obstacle", new BoxGeometry(1, 1, 1), [0.75, 0, 0]],
    ],
    [
      ["base", "arm", "prismatic"],
      ["base", "obstacle", "fixed"],
    ],
  );
  const collision = engine.findCollision();
  assert.deepEqual(
    new Set([collision.linkA, collision.linkB]),
    new Set(["arm", "obstacle"]),
  );
  assert.equal(engine.getDiagnostics().pairCount, 1);
  engine.dispose();
  const allPairs = createCollisionEngine(robot, doc, { ignoreAdjacent: false });
  assert.equal(allPairs.getDiagnostics().pairCount, 2);
  allPairs.dispose();
});

test("a transitive fixed assembly is a single rigid body", () => {
  const { engine } = fixture(
    [
      ["base", new BoxGeometry(1, 1, 1)],
      ["adapter", new BoxGeometry(1, 1, 1)],
      ["sensor", new BoxGeometry(1, 1, 1)],
    ],
    [
      ["base", "adapter", "fixed"],
      ["adapter", "sensor", "fixed"],
    ],
  );
  assert.equal(engine.findCollision(), null);
  assert.equal(engine.getDiagnostics().pairCount, 0);
  engine.dispose();
});

test("open meshes report a limitation and still detect triangle contact", () => {
  const { robot, engine } = fixture([
    ["sheet", new PlaneGeometry(4, 4)],
    ["solid", new BoxGeometry(1, 1, 1)],
  ]);
  assert.equal(engine.findCollision().type, "surface");
  assert.deepEqual(
    engine.getDiagnostics().warnings.map((w) => w.code),
    ["OPEN_COLLISION_MESH"],
  );
  robot.links.solid.position.z = 0.6;
  assert.equal(engine.findCollision(), null);
  engine.dispose();
});

test("cached resources survive pose checks; invalidation rebuilds and disposal preserves source geometry", () => {
  const source = new BoxGeometry(1, 1, 1);
  const originalIndices = Array.from(source.index.array);
  let cloneCount = 0,
    sourceDisposed = false;
  source.addEventListener("dispose", () => {
    sourceDisposed = true;
  });
  const clone = source.clone.bind(source);
  source.clone = () => {
    cloneCount++;
    return clone();
  };
  const { robot, engine } = fixture([
    ["a", source],
    ["b", source, [5, 0, 0]],
  ]);
  for (let i = 0; i < 100; i++) assert.equal(engine.findCollision(), null);
  assert.equal(cloneCount, 1);
  assert.deepEqual(Array.from(source.index.array), originalIndices);
  assert.equal(source.boundsTree, undefined);
  robot.links.b.children[0].add(
    new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()),
  );
  engine.invalidate();
  assert.equal(engine.getDiagnostics().colliderCount, 3);
  assert.equal(cloneCount, 2);
  engine.dispose();
  assert.equal(sourceDisposed, false);
  assert.throws(() => engine.findCollision(), /disposed/);
});

test("invalid geometry and singular transforms fail explicitly rather than reporting a safe pose", () => {
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    "position",
    new BufferAttribute(
      new Float32Array([0, 0, 0, 1, 0, 0, Infinity, 1, 0]),
      3,
    ),
  );
  const invalid = fixture([["bad", geometry]]);
  assert.throws(() => invalid.engine.findCollision(), /non-finite/);
  invalid.engine.dispose();
  const brokenIndex = new BoxGeometry(1, 1, 1);
  brokenIndex.index.setX(0, 65000);
  const malformed = fixture([["bad-index", brokenIndex]]);
  assert.throws(() => malformed.engine.findCollision(), /invalid vertex index/);
  malformed.engine.dispose();
  const singular = fixture([
    ["a", new BoxGeometry(1, 1, 1)],
    ["b", new BoxGeometry(1, 1, 1)],
  ]);
  singular.robot.links.a.scale.x = 0;
  assert.throws(
    () => singular.engine.findCollision(),
    /Invalid collision transform/,
  );
  singular.engine.dispose();
});
