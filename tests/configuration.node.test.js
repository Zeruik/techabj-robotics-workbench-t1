import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync } from "fflate";
import {
  preparePlan,
  describeModel,
  sampleBases,
  scanCandidate,
} from "../src/core/configuration.js";
import { buildRosPackage, inspectRos, packageName } from "../src/core/ros2.js";

const parse = (xml) => new DOMParser().parseFromString(xml, "application/xml");
const xml = (el) => new XMLSerializer().serializeToString(el);
const arm = () =>
  parse(
    '<robot name="Demo Arm"><link name="base"/><link name="arm"><visual><origin xyz="1 2 3"/><geometry><box size="1 2 3"/></geometry><material name="red"/></visual><inertial><mass value="4"/></inertial></link><joint name="elbow" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="0 0 -3"/><limit lower="-1" upper="2" velocity="1"/></joint></robot>',
  );
const base = { version: 1, revision: "A" };
const bounds = new Map([["arm", { size: [1, 2, 3], center: [1, 2, 3] }]]);
const plan = (doc, patch) =>
  preparePlan(doc, { ...base, ...patch }, "A", bounds);
const preview = {
  normalizeAxes: true,
  collision: true,
  inertia: true,
  defaults: { angular: { velocity: 5, effort: 12 } },
};
test("review is atomic, normalizes signed axes and fills gaps without overriding ratings", () => {
  const doc = arm(),
    before = xml(doc);
  const next = plan(doc, preview);
  assert.equal(xml(doc), before);
  const r = describeModel(next.doc);
  assert.equal(r.root, "base");
  assert.deepEqual(r.tips, ["arm"]);
  assert.equal(r.links[1].collision, 1);
  assert.equal(r.links[1].inertia, true);
  assert.equal(r.joints[0].velocity, 1);
  assert.equal(r.joints[0].effort, 12);
  assert.deepEqual(r.joints[0].axis, [0, 0, -1]);
  assert.match(xml(next.doc), /<collision><origin xyz="1 2 3"\/><geometry>/);
  assert.equal(
    next.doc
      .getElementsByTagName("collision")[0]
      .getElementsByTagName("material").length,
    0,
  );
  assert.deepEqual(plan(next.doc, preview).changes, []);
  assert.deepEqual(inspectRos(next.doc, [], "test_description").errors, []);
});
test("JSON plan rejects stale, extra, duplicate, cyclic, malformed and nonfinite edits", () => {
  const doc = arm(),
    before = xml(doc);
  for (const patch of [
    { revision: "B" },
    { version: 2 },
    { command: "not allowed" },
    { normalizeAxes: "yes" },
    { collision: 2 },
    { joints: [{ name: "other" }] },
    { joints: [{ name: "elbow", parent: "arm" }] },
    { joints: [{ name: "elbow", xyz: [1, NaN, 3] }] },
    { joints: [{ name: "elbow", axis: [0, 0, 0] }] },
    { joints: [{ name: "elbow", lower: 22 }] },
    { joints: [{ name: "elbow" }, { name: "elbow" }] },
    { joints: [{ name: "elbow", effort: -1 }] },
    { masses: [{ name: "arm", kg: 0 }] },
    { masses: [{ name: "arm" }] },
    { defaults: { angular: { speed: 2 } } },
    JSON.parse('{"__proto__":{}}'),
  ]) {
    assert.throws(() => plan(doc, patch));
    assert.equal(xml(doc), before);
  }
});
test("a static assembly receives a prismatic joint, origin, mass and linear defaults", () => {
  const doc = parse(
    '<robot name="fixture"><link name="base"/><link name="arm"/><joint name="slide" type="fixed"><parent link="base"/><child link="arm"/><axis xyz="0 0 0"/></joint></robot>',
  );
  const r = describeModel(
    plan(doc, {
      joints: [
        {
          name: "slide",
          type: "prismatic",
          lower: 0,
          upper: 0.06,
          axis: [0, 1, 0],
          xyz: [0.1, 0, 0],
          rpy: [0, 0, 0.5],
        },
      ],
      masses: [{ name: "arm", kg: 0.36 }],
      defaults: {
        angular: { effort: 99 },
        linear: { effort: 5, velocity: 0.12 },
      },
    }).doc,
  );
  assert.equal(r.joints[0].effort, 5);
  assert.equal(r.joints[0].velocity, 0.12);
  assert.deepEqual(r.joints[0].xyz, [0.1, 0, 0]);
  assert.equal(r.joints[0].rpy[2], 0.5);
  assert.equal(r.links[1].mass, 0.36);
  assert.equal(r.validation.errors.length, 0);
  assert.throws(
    () => plan(doc, { joints: [{ name: "slide", type: "prismatic" }] }),
    /lower/,
  );
});
test("mimic coupling and unit changes are not silently broken", () => {
  const doc = parse(
    '<robot name="fixture"><link name="a"/><link name="b"/><link name="c"/><joint name="master" type="continuous"><parent link="a"/><child link="b"/></joint><joint name="slave" type="continuous"><parent link="b"/><child link="c"/><mimic joint="master" multiplier="-1"/></joint></robot>',
  );
  assert.throws(
    () => plan(doc, { joints: [{ name: "slave", axis: [1, 0, 0] }] }),
    /mimic/,
  );
  assert.throws(
    () => plan(doc, { joints: [{ name: "master", type: "fixed" }] }),
    /coupled/,
  );
  const converted = describeModel(
    plan(arm(), {
      joints: [{ name: "elbow", type: "prismatic", lower: 0, upper: 1 }],
    }).doc,
  );
  assert.equal(converted.joints[0].velocity, null);
});
test("sampling bases cover extended robots and margins leave unblocked bounds unchanged", () => {
  const bases = sampleBases(48);
  assert.equal(bases[12], 41);
  assert.equal(new Set(bases).size, 48);
  assert.ok(bases.every((n) => Number.isInteger(n) && n >= 2));
  const args = {
    lower: { value: -2, blocked: false },
    upper: { value: 1, blocked: false },
    current: 0,
    step: 0.1,
  };
  assert.deepEqual(scanCandidate(args), { lower: -2, upper: 1 });
  args.upper.blocked = true;
  assert.deepEqual(scanCandidate(args), { lower: -2, upper: 0.9 });
  args.lower.value = 1;
  assert.equal(scanCandidate(args), null);
});
test("ROS 2 rejects invalid package names, missing limits and ambiguous mesh files", async () => {
  assert.equal(packageName("Go2_Description"), "go2_description");
  assert.equal(packageName("42 Arm"), "robot_42_arm_description");
  for (const name of [
    "../bad",
    "a;cmd",
    "MyPackage",
    "invalid\nname",
    "install",
    ["valid_string_but_wrong_type"],
    null,
    "1bad",
    "a".repeat(64),
  ]) {
    assert.ok(
      inspectRos(arm(), [], name).errors.some((e) => /Package/.test(e)),
    );
  }
  assert.deepEqual(inspectRos(arm(), [], "arm_description").errors, [
    "arm · incomplete inertial",
    "elbow · effort",
  ]);
  const doc = parse(
    '<robot name="r"><link name="base"><visual><geometry><mesh filename="arm.stl"/></geometry></visual></link></robot>',
  );
  const files = ["a/arm.stl", "b/arm.stl"].map((relativePath) => ({
    relativePath,
  }));
  assert.match(
    inspectRos(doc, files, "arm_description").errors[0],
    /Ambiguous/,
  );
  await assert.rejects(
    () => buildRosPackage({ doc, files: [], name: "arm_description" }),
    /Missing/,
  );
});
test("only referenced assets are packaged, URI remaps deduplicate meshes and exclude plugin code", async () => {
  const doc = parse(
    '<robot name="arm"><link name="base"><visual><geometry><mesh filename="package://old/meshes/arm.stl"/></geometry></visual></link><gazebo><plugin name="do-not-ship" filename="private.so"/></gazebo><ros2_control name="ignored" type="system"/></robot>',
  );
  const next = plan(doc, { collision: true }).doc;
  const files = [
    { relativePath: "old/meshes/arm.stl" },
    { relativePath: "private.txt" },
  ];
  const zip = await buildRosPackage({
    doc: next,
    files,
    name: "arm_description",
    serialize: xml,
    readAsset: async (f) => {
      assert.equal(f, files[0]);
      return new Uint8Array([1, 2, 3]);
    },
  });
  const entries = unzipSync(zip);
  const robot = strFromU8(entries["arm_description/urdf/robot.urdf"]);
  assert.equal(
    robot.match(/package:\/\/arm_description\/meshes\/asset_001.stl/g).length,
    2,
  );
  assert.doesNotMatch(robot, /plugin|ros2_control|gazebo/);
  assert.match(xml(next), /package:\/\/old/);
  assert.equal(
    Object.keys(entries).filter((p) => p.includes("meshes/")).length,
    1,
  );
  assert.doesNotMatch(Object.keys(entries).join(" "), /private/);
  assert.match(
    strFromU8(entries["arm_description/rviz/model.rviz"]),
    /Fixed Frame: "base"/,
  );
});
test("ROS 2 refuses to produce a broken material dependency", async () => {
  const doc = parse(
    '<robot name="r"><link name="l"><visual><geometry><mesh filename="arm.obj"/></geometry></visual></link></robot>',
  );
  await assert.rejects(
    () =>
      buildRosPackage({
        doc,
        files: [{ relativePath: "arm.obj" }],
        name: "r_description",
        serialize: xml,
        readAsset: async () => strToU8("mtllib external.mtl\n"),
      }),
    /MTL/,
  );
});
test("Go2 package uses correct TF root, every mesh resolves, no credential or local paths", async () => {
  const doc = parse(
    await readFile("public/robots/unitree-go2/go2_description.urdf", "utf8"),
  );
  const files = [
    ...new Set(
      [...doc.getElementsByTagName("mesh")].map((m) =>
        m.getAttribute("filename").slice(10),
      ),
    ),
  ].map((relativePath) => ({ relativePath }));
  const check = inspectRos(doc, files, "go2_description");
  assert.equal(check.root, "base");
  assert.deepEqual(check.errors, []);
  assert.equal(files.length, 7);
  assert.equal(
    describeModel(doc).joints.filter((j) => j.type === "revolute").length,
    12,
  );
});

test("shared CAD frame survives reparenting, pivot rotation, visual copy and inertia estimation", () => {
  const doc = arm();
  const result = plan(doc, {
    ...preview,
    preserveAssembly: true,
    joints: [
      {
        name: "elbow",
        xyz: [1, 1, 0],
        rpy: [0, 0, Math.PI / 2],
      },
    ],
  });
  const link = describeModel(result.doc).links[1];
  for (const shape of [...link.visuals, ...link.colliders]) {
    assert.deepEqual(shape.xyz, [1, 0, 3]);
    assert.ok(Math.abs(shape.rpy[2] + Math.PI / 2) < 1e-10);
  }
  // The visual box and its estimated center of mass coincide, even after rebasing.
  assert.deepEqual(link.centerOfMass, [1, 0, 3]);
  assert.ok(Math.abs(link.inertiaRpy[2] + Math.PI / 2) < 1e-10);
  assert.equal(link.tensor.ixx, (4 * (2 ** 2 + 3 ** 2)) / 12);
  assert.equal(describeModel(doc).links[1].inertia, false);
  const chain = parse(
    '<robot name="chain"><link name="base"/><link name="a"/><link name="b"><visual><geometry><sphere radius="1"/></geometry></visual></link><link name="c"><collision><geometry><box size="1 1 1"/></geometry></collision></link><joint name="a0" type="fixed"><parent link="base"/><child link="a"/><origin xyz="1 0 0"/></joint><joint name="b0" type="fixed"><parent link="base"/><child link="b"/></joint><joint name="c0" type="fixed"><parent link="b"/><child link="c"/><origin xyz="0 0 1"/></joint></robot>',
  );
  const next = plan(chain, {
    preserveAssembly: true,
    joints: [{ name: "b0", parent: "a", xyz: [0, 2, 0] }],
  });
  const output = describeModel(next.doc);
  assert.deepEqual(output.links[2].visuals[0].xyz, [-1, -2, 0]);
  assert.deepEqual(output.links[3].colliders[0].xyz, [-1, -2, 0]);
  assert.throws(() =>
    plan(chain, {
      preserveAssembly: true,
      joints: [{ name: "b0", parent: "c" }],
    }),
  );
});

test("KDL preview avoids name collisions and keeps inertia in the source model", async () => {
  const doc = parse(
    '<robot name="arm"><link name="base"><inertial><mass value="2"/><inertia ixx="1" iyy="1" izz="1" ixy="0" ixz="0" iyz="0"/></inertial></link><link name="workbench_root"/><joint name="workbench_root_1_mount" type="fixed"><parent link="base"/><child link="workbench_root"/></joint></robot>',
  );
  const checks = inspectRos(doc, [], "arm_description");
  assert.equal(checks.previewRoot, "workbench_root_2");
  const pkg = unzipSync(
    await buildRosPackage({
      doc,
      files: [],
      name: "arm_description",
      serialize: xml,
    }),
  );
  assert.match(
    strFromU8(pkg["arm_description/launch/display.launch.py"]),
    /workbench_root_2/,
  );
  assert.doesNotMatch(
    strFromU8(pkg["arm_description/urdf/robot.urdf"]),
    /workbench_root_2/,
  );
  assert.match(
    strFromU8(pkg["arm_description/urdf/robot.urdf"]),
    /inertia ixx="1"/,
  );
  assert.equal(inspectRos(arm(), [], "arm_description").previewRoot, "base");
});
