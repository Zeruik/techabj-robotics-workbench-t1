import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  SphereGeometry,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  inspectGeometryVolume,
  renameLinkInDocument,
  setLinkMass,
  validateUrdf,
} from "../src/core/urdf.js";

const parse = (xml) => new DOMParser().parseFromString(xml, "application/xml");
const basic = (
  joint = '<joint name="hinge" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="0 0 1"/><limit lower="-1" upper="1" velocity="2" effort="5"/></joint>',
) =>
  parse(
    `<robot name="test"><link name="base"/><link name="arm"/>${joint}</robot>`,
  );
const messages = (doc) => validateUrdf(doc).errors.join("\n");
const link = (doc) => doc.getElementsByTagName("link")[0];

test("official vendored Go2 has a valid URDF tree and physical values", async () => {
  const text = await readFile(
    new URL(
      "../public/robots/unitree-go2/go2_description.urdf",
      import.meta.url,
    ),
    "utf8",
  );
  const result = validateUrdf(parse(text));
  assert.equal(result.links, 42);
  assert.equal(result.joints, 41);
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.length, 2);
  assert.ok(
    result.warnings.every((value) =>
      /^(imu|radar) 为零质量固定坐标系/.test(value),
    ),
  );
});

test("counts only robot joints and links, excluding nested transmission tags", () => {
  const doc = basic();
  const transmission = doc.createElement("transmission");
  const extra = doc.createElement("joint");
  extra.setAttribute("name", "hinge");
  transmission.appendChild(extra);
  doc.documentElement.appendChild(transmission);
  assert.deepEqual(validateUrdf(doc), {
    errors: [],
    warnings: [],
    links: 2,
    joints: 1,
  });
});

test("rejects duplicate links, multiple parents, cycles and disconnected roots", () => {
  assert.match(
    messages(parse('<robot name="r"><link name="a"/><link name="a"/></robot>')),
    /名称重复/,
  );
  assert.match(
    messages(parse('<robot name="r"><link name="a"/><link name="b"/></robot>')),
    /根 Link/,
  );
  const joint = (name, a, b) =>
    `<joint name="${name}" type="fixed"><parent link="${a}"/><child link="${b}"/></joint>`;
  assert.match(
    messages(
      parse(
        `<robot name="r"><link name="a"/><link name="b"/>${joint("one", "a", "b")}${joint("two", "b", "a")}</robot>`,
      ),
    ),
    /环路/,
  );
  assert.match(
    messages(
      parse(
        `<robot name="r"><link name="a"/><link name="b"/>${joint("one", "a", "b")}${joint("two", "a", "b")}</robot>`,
      ),
    ),
    /多个父关节/,
  );
});

test("rejects nonfinite values, reversed bounds and zero movable axes; equal limits are valid", () => {
  const doc = basic(),
    joint = doc.getElementsByTagName("joint")[0],
    limit = doc.getElementsByTagName("limit")[0];
  limit.setAttribute("lower", "1");
  limit.setAttribute("upper", "1");
  assert.deepEqual(validateUrdf(doc).errors, []);
  limit.setAttribute("lower", "2");
  assert.match(messages(doc), /lower 不能大于 upper/);
  limit.setAttribute("lower", "NaN");
  assert.match(messages(doc), /有限数/);
  limit.setAttribute("lower", "-1");
  limit.setAttribute("effort", "-1");
  assert.match(messages(doc), /非负有限数/);
  doc.getElementsByTagName("axis")[0].setAttribute("xyz", "0 0 0");
  assert.match(messages(doc), /非零/);
  joint.setAttribute("type", "fixed");
  assert.doesNotMatch(messages(doc), /非零/);
});

test("validates mimic references and detects dependency cycles without recursive loading", () => {
  const doc = parse(
    '<robot name="r"><link name="a"/><link name="b"/><link name="c"/><joint name="j1" type="continuous"><parent link="a"/><child link="b"/><mimic joint="j2"/></joint><joint name="j2" type="continuous"><parent link="b"/><child link="c"/><mimic joint="j1"/></joint></robot>',
  );
  assert.match(messages(doc), /mimic 依赖存在环路/);
  doc.getElementsByTagName("mimic")[1].setAttribute("joint", "missing");
  assert.match(messages(doc), /mimic 引用了不存在/);
});

test("rejects invalid geometry and indefinite inertias and warns on impossible principal inertias", () => {
  const doc = parse(
    '<robot name="r"><link name="a"><visual><geometry><box size="1 0 2"/></geometry></visual><inertial><mass value="2"/><inertia ixx="1" iyy="1" izz="1" ixy="2" ixz="0" iyz="0"/></inertial></link></robot>',
  );
  assert.match(messages(doc), /box.size/);
  assert.match(messages(doc), /惯性张量/);
  doc.getElementsByTagName("box")[0].setAttribute("size", "1 1 2");
  const inertia = doc.getElementsByTagName("inertia")[0];
  inertia.setAttribute("ixy", "0");
  inertia.setAttribute("izz", "4");
  assert.deepEqual(validateUrdf(doc).errors, []);
  assert.ok(
    validateUrdf(doc).warnings.some((value) => value.includes("三角关系")),
  );
});

test("link rename updates standard reference fields without altering substrings or mesh filenames", () => {
  const doc = parse(
    '<robot name="r"><link name="base"/><link name="arm"><visual><geometry><mesh filename="arm.stl"/></geometry></visual></link><joint name="arm_joint" type="fixed"><parent link="base"/><child link="arm"/></joint><gazebo reference="arm"><plugin name="p"><bodyName>arm</bodyName><description>arm</description></plugin></gazebo><disable_collisions link1="arm" link2="base"/><chain base_link="base" tip_link="arm"/></robot>',
  );
  renameLinkInDocument(doc, "arm", "手臂_2");
  assert.equal(
    doc.getElementsByTagName("child")[0].getAttribute("link"),
    "手臂_2",
  );
  assert.equal(
    doc.getElementsByTagName("gazebo")[0].getAttribute("reference"),
    "手臂_2",
  );
  assert.equal(doc.getElementsByTagName("bodyName")[0].textContent, "手臂_2");
  assert.equal(
    doc.getElementsByTagName("disable_collisions")[0].getAttribute("link1"),
    "手臂_2",
  );
  assert.equal(
    doc.getElementsByTagName("chain")[0].getAttribute("tip_link"),
    "手臂_2",
  );
  assert.equal(doc.getElementsByTagName("description")[0].textContent, "arm");
  assert.equal(
    doc.getElementsByTagName("mesh")[0].getAttribute("filename"),
    "arm.stl",
  );
  const snapshot = new XMLSerializer().serializeToString(doc);
  assert.throws(() => renameLinkInDocument(doc, "手臂_2", "base"), /已存在/);
  assert.throws(() => renameLinkInDocument(doc, "手臂_2", "bad name"), /名称/);
  assert.equal(new XMLSerializer().serializeToString(doc), snapshot);
});

test("changing mass scales all six tensor terms and preserves inertial origin", () => {
  const doc = parse(
    '<robot name="r"><link name="a"><inertial><origin xyz="1 2 3" rpy="0.2 0.3 0.4"/><mass value="2"/><inertia ixx="3" iyy="4" izz="5" ixy="0.2" ixz="0.1" iyz="0.3"/></inertial></link></robot>',
  );
  assert.equal(setLinkMass(link(doc), 6).source, "scaled");
  const tensor = doc.getElementsByTagName("inertia")[0];
  assert.equal(Number(tensor.getAttribute("ixx")), 9);
  assert.ok(Math.abs(Number(tensor.getAttribute("iyz")) - 0.9) < 1e-12);
  assert.equal(
    doc.getElementsByTagName("origin")[0].getAttribute("rpy"),
    "0.2 0.3 0.4",
  );
});

test("new inertia uses local box and XML document, with no mutation on invalid input", () => {
  const doc = parse('<robot name="r"><link name="a"/></robot>');
  const before = new XMLSerializer().serializeToString(doc);
  assert.throws(() => setLinkMass(link(doc), 2), /包围盒/);
  assert.throws(
    () => setLinkMass(link(doc), NaN, { size: [1, 1, 1], center: [0, 0, 0] }),
    /质量/,
  );
  assert.equal(new XMLSerializer().serializeToString(doc), before);
  assert.equal(
    setLinkMass(link(doc), 12, { size: [1, 2, 3], center: [0.5, 1, 1.5] })
      .source,
    "box-estimate",
  );
  assert.equal(
    Number(doc.getElementsByTagName("inertia")[0].getAttribute("ixx")),
    13,
  );
  assert.equal(
    doc.getElementsByTagName("origin")[0].getAttribute("xyz"),
    "0.5 1 1.5",
  );
  assert.doesNotMatch(
    new XMLSerializer().serializeToString(doc),
    /xmlns=.*xhtml/,
  );
  assert.deepEqual(validateUrdf(doc).errors, []);
});

test("volume welds indexed and unindexed closed meshes, independent of translation and global winding", () => {
  for (const geometry of [
    new BoxGeometry(2, 3, 4),
    new BoxGeometry(2, 3, 4).toNonIndexed(),
    new BoxGeometry(2, 3, 4).translate(1000, -1000, 500),
  ]) {
    const result = inspectGeometryVolume(geometry);
    assert.equal(result.suitable, true, result.reason);
    assert.ok(Math.abs(result.volume - 24) < 1e-8);
  }
  const sphere = inspectGeometryVolume(new SphereGeometry(1, 24, 16));
  assert.equal(sphere.suitable, true, sphere.reason);
  assert.ok(sphere.volume > 4 && sphere.volume < 4.2);
});

test("volume rejects open meshes, inconsistent winding, nonfinite coordinates and invalid indices", () => {
  const open = new BoxGeometry().toNonIndexed();
  open.setAttribute(
    "position",
    new Float32BufferAttribute(open.attributes.position.array.slice(9), 3),
  );
  assert.equal(inspectGeometryVolume(open).suitable, false);
  const flipped = new BoxGeometry().toNonIndexed(),
    p = flipped.attributes.position;
  const a = [p.getX(0), p.getY(0), p.getZ(0)],
    b = [p.getX(1), p.getY(1), p.getZ(1)];
  p.setXYZ(0, ...b);
  p.setXYZ(1, ...a);
  assert.match(inspectGeometryVolume(flipped).reason, /方向不一致/);
  p.setX(0, Infinity);
  assert.equal(inspectGeometryVolume(flipped).suitable, false);
  const invalid = new BoxGeometry();
  invalid.index.setX(0, 65500);
  assert.equal(inspectGeometryVolume(invalid).suitable, false);
  assert.equal(inspectGeometryVolume(new BufferGeometry()).suitable, false);
});

test("closed disconnected components with opposite winding are not silently cancelled", () => {
  const box = new BoxGeometry().toNonIndexed(),
    reversed = new BoxGeometry(2, 2, 2).toNonIndexed().translate(5, 0, 0);
  const p = reversed.attributes.position;
  for (let i = 0; i < p.count; i += 3) {
    const a = [p.getX(i), p.getY(i), p.getZ(i)],
      b = [p.getX(i + 1), p.getY(i + 1), p.getZ(i + 1)];
    p.setXYZ(i, ...b);
    p.setXYZ(i + 1, ...a);
  }
  const result = inspectGeometryVolume(mergeGeometries([box, reversed]));
  assert.equal(result.suitable, false);
  assert.match(result.reason, /壳体方向相反/);
  const sameWinding = inspectGeometryVolume(
    mergeGeometries([
      box,
      new BoxGeometry(2, 2, 2).toNonIndexed().translate(5, 0, 0),
    ]),
  );
  assert.equal(sameWinding.suitable, true);
  assert.ok(Math.abs(sameWinding.volume - 9) < 1e-10);
});
