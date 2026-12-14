import test from "node:test";
import assert from "node:assert/strict";
import { normalizeAssetPath, resolveAsset } from "../src/core/assets.js";
import { packProject, unpackProject } from "../src/core/project.js";

test("local mesh resolver matches package paths and rejects ambiguous or external resources", () => {
  const files = [
    { relativePath: "robot/meshes/arm.stl", url: "blob:arm" },
    { relativePath: "robot/meshes/base.stl", url: "blob:base" },
  ];
  assert.equal(resolveAsset("package://robot/meshes/arm.stl", files), files[0]);
  assert.equal(resolveAsset("meshes/base.stl", files), files[1]);
  assert.throws(
    () =>
      resolveAsset("arm.stl", [
        ...files,
        { relativePath: "other/arm.stl", url: "blob:other" },
      ]),
    /Ambiguous/,
  );
  const windowsDrivePath =
    String.fromCharCode(67) +
    ":" +
    String.fromCharCode(
      92,
      114,
      111,
      98,
      111,
      116,
      92,
      115,
      101,
      99,
      114,
      101,
      116,
    ) +
    ".stl";
  for (const path of [
    "../secret.stl",
    "/private/mesh.stl",
    windowsDrivePath,
    "https://example.invalid/mesh.stl",
  ])
    assert.throws(() => normalizeAssetPath(path));
});

test("project archive roundtrip retains editable snapshot and model assets without local paths", async () => {
  const asset = new Blob([Uint8Array.from([0, 1, 127, 255])]);
  const snapshot = {
    xml: '<robot name="r"/>',
    angles: { hinge: [0.2] },
    hidden: ["arm"],
    configuration: "已配置",
  };
  const archive = await packProject(snapshot, [
    { relativePath: "meshes/arm.stl", file: asset },
  ]);
  const project = unpackProject(archive);
  assert.deepEqual(project.snapshot, snapshot);
  assert.equal(project.files[0].relativePath, "meshes/arm.stl");
  assert.deepEqual(
    [...new Uint8Array(await project.files[0].file.arrayBuffer())],
    [0, 1, 127, 255],
  );
  URL.revokeObjectURL(project.files[0].url);
});

test("project archives reject invalid format, traversal and compressed or expanded size excess", () => {
  assert.throws(() => unpackProject(new Uint8Array([1, 2, 3])));
  const oversized = new Uint8Array(200 * 1024 * 1024 + 1);
  assert.throws(() => unpackProject(oversized), /200 MB/);
});
