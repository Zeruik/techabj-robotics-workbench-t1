import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
const arm =
  '<robot name="Demo Arm"><link name="base"><visual><geometry><box size=".1 .1 .1"/></geometry></visual></link><link name="arm"><visual><geometry><box size=".1 .2 .3"/></geometry></visual><inertial><mass value="4"/></inertial></link><joint name="elbow" type="revolute"><parent link="base"/><child link="arm"/><axis xyz="0 0 -3"/><limit lower="-1" upper="2" velocity="1"/></joint></robot>';
const importFile = async (page, content = arm, other = []) => {
  await page.goto("/?blank=1");
  await page.locator("#file-picker").setInputFiles([
    {
      name: "test.urdf",
      mimeType: "application/xml",
      buffer: Buffer.from(content),
    },
    ...other,
  ]);
  await expect(page.locator("#ros-open")).toBeEnabled({ timeout: 25000 });
};
async function archive(page, trigger) {
  const waiting = page.waitForEvent("download");
  await trigger();
  const download = await waiting;
  return unzipSync(await readFile(await download.path()));
}
test("form preview fills gaps with review, undo, redo, ROS 2 export and project round trip", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await importFile(page);
  const original = await page.evaluate(() => window.techabj.inspect());
  expect(original.ros2.errors).toContain("elbow · effort");
  expect(original.validation.errors).toEqual([]);
  await page.locator("#ros-open").click();
  await expect(page.locator("#ros-package")).toHaveValue(
    "demo_arm_description",
  );
  await expect(page.locator("#ros-download")).toBeDisabled();
  await page.locator("#ros-recommend").click();
  await expect(page.locator("#ros-collision")).toBeChecked();
  await expect(page.locator("#ros-inertia")).toBeChecked();
  await expect(page.locator("#ros-result")).toContainText("elbow · effort");
  await page.locator("#ros-angular-velocity").fill("22");
  await page.locator("#ros-angular-effort").fill("4");
  await page.locator("#ros-preview").click();
  await expect(page.locator("#ros-result")).toContainText("box-estimate");
  expect(await page.evaluate(() => window.techabj.inspect())).toEqual(original);
  await page.locator("#ros-angular-effort").fill("6");
  await expect(page.locator("#ros-apply")).toBeDisabled();
  await page.locator("#ros-preview").click();
  await page.locator("#ros-apply").click();
  await expect(page.locator("#ros-dialog")).toBeHidden();
  await expect(page.locator("#ros-open")).toBeEnabled();
  const model = await page.evaluate(() => window.techabj.inspect());
  expect(model.links[1].inertia).toBe(true);
  expect(model.joints[0]).toMatchObject({
    velocity: 1,
    effort: 6,
    lower: -1,
    upper: 2,
    axis: [0, 0, -1],
  });
  expect(model.collision.colliderCount).toBe(2);
  expect(model.ros2.errors).toEqual([]);
  await page.locator("#undo-config").click();
  await expect(page.locator("#source-editor")).not.toHaveValue(/effort=/);
  await page.locator("#redo-config").click();
  await expect(page.locator("#source-editor")).toHaveValue(/effort="6"/);
  await page.locator("#ros-open").click();
  await page.locator("#ros-package").fill("../robot");
  await expect(page.locator("#ros-download")).toBeDisabled();
  await page.locator("#ros-package").fill("arm_description");
  const entries = await archive(page, () =>
    page.locator("#ros-download").click(),
  );
  expect(strFromU8(entries["arm_description/urdf/robot.urdf"])).toContain(
    'effort="6"',
  );
  expect(
    strFromU8(entries["arm_description/launch/display.launch.py"]),
  ).toContain("robot_state_publisher");
  await page.locator("#ros-close").click();
  const dl = page.waitForEvent("download");
  await page.locator("#save-project").click();
  const saved = await readFile(await (await dl).path());
  await page.locator("#project-picker").setInputFiles({
    name: "arm.urdfw",
    mimeType: "application/zip",
    buffer: saved,
  });
  await expect(page.locator("#model-name")).toHaveText("arm.urdfw");
  expect((await page.evaluate(() => window.techabj.inspect())).joints).toEqual(
    model.joints,
  );
  expect(errors).toEqual([]);
});
test("AI proposal is review-only, revision bound, supports manual JSON and English in small windows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await importFile(page);
  await page.locator("#language-toggle").click();
  const revision = await page.evaluate(() => window.techabj.status().revision);
  const plan = {
    version: 1,
    revision,
    joints: [{ name: "elbow", axis: [0, 1, 0], effort: 12, xyz: [0.25, 0, 0] }],
  };
  const preview = await page.evaluate((p) => window.techabj.preview(p), plan);
  expect(preview.changes).toHaveLength(3);
  expect(
    await page.evaluate(() => window.techabj.inspect().joints[0].effort),
  ).toBeNull();
  await expect(page.locator("#ros-title")).toHaveText(/Configuration review/);
  expect(
    await page
      .locator("#ros-dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.locator("#agent-panel summary").click();
  await page.locator("#agent-plan").fill('{"version":1,"run":"no"}');
  await page.locator("#agent-preview").click();
  await expect(page.locator("#ros-result")).toContainText("Unknown field");
  await expect(page.locator("#ros-apply")).toBeDisabled();
  await page.locator("#agent-plan").fill(JSON.stringify(plan));
  await page.locator("#agent-preview").click();
  await page.locator("#ros-apply").click();
  await expect(page.locator("#ros-dialog")).toBeHidden();
  await expect(page.locator("#ros-open")).toBeEnabled();
  expect(
    await page.evaluate(() => window.techabj.inspect().joints[0].xyz),
  ).toEqual([0.25, 0, 0]);
  await expect(
    page.evaluate((p) => window.techabj.preview(p), plan),
  ).rejects.toThrow(/Stale/);
  await page.locator("#ros-close").click();
  await page.locator("#source-tab").click();
  await page.locator("#source-editor").fill(arm);
  await expect(
    page.evaluate(() => window.techabj.exportRos2()),
  ).rejects.toThrow(/pending/);
});
test("ROS folder import ignores unrelated files and OBJ gets actual geometry", async ({
  page,
}) => {
  const obj = Buffer.from(
    "v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 2 4 3\nf 1 4 2\nf 3 4 1\n",
  );
  const urdf =
    '<robot name="mesh"><link name="base"><visual><geometry><mesh filename="package://mesh_description/meshes/mesh.obj"/></geometry></visual></link></robot>';
  await importFile(page, urdf, [
    {
      name: "package.xml",
      mimeType: "application/xml",
      buffer: Buffer.from("<package/>"),
    },
    {
      name: "private.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("PRIVATE"),
    },
    { name: "mesh.obj", mimeType: "text/plain", buffer: obj },
  ]);
  await expect(page.locator(".mass-target")).toHaveCount(1);
  const entries = await archive(page, () =>
    page.evaluate(() => window.techabj.exportRos2()),
  );
  const data = entries["mesh_description/meshes/asset_001.obj"];
  expect(Buffer.from(data)).toEqual(obj);
  expect(Object.keys(entries).some((f) => f.includes("private"))).toBe(false);
  expect(strFromU8(entries["mesh_description/urdf/robot.urdf"])).toContain(
    "package://mesh_description/meshes/asset_001.obj",
  );
});
test("position limits remain stable on repeated auto scans, negative-only ranges start in bounds", async ({
  page,
}) => {
  const xml =
    '<robot name="lock"><link name="base"/><link name="slide"><collision><geometry><box size="0.04 0.04 0.04"/></geometry></collision></link><link name="stop"><collision><geometry><box size="0.04 0.04 0.04"/></geometry></collision></link><joint name="j" type="prismatic"><parent link="base"/><child link="slide"/><limit lower="-1" upper="-0.1" velocity="1" effort="1"/></joint><joint name="s" type="fixed"><origin xyz="-0.2 0 0"/><parent link="base"/><child link="stop"/></joint></robot>';
  await importFile(page, xml);
  const first = await page.evaluate(() => window.techabj.inspect());
  expect(first.pose.j[0]).toBeCloseTo(-0.55);
  expect(first.joints[0].upper).toBeLessThan(-0.24);
  expect(first.joints[0].lower).toBe(-1);
  await page.evaluate(() => window.techabj.configure());
  const second = await page.evaluate(() => window.techabj.inspect());
  expect(second.joints).toEqual(first.joints);
  expect(second.pose).toEqual(first.pose);
});

test("partly missing position bounds need explicit input before ROS export", async ({
  page,
}) => {
  await importFile(page, arm.replace('upper="2" ', ""));
  expect(
    (await page.evaluate(() => window.techabj.inspect())).ros2.errors,
  ).toContain("elbow · lower / upper");
  await page.locator("#ros-open").click();
  await expect(page.locator('[data-bound="lower"]')).toBeDisabled();
  await page.locator('[data-bound="upper"]').fill("-2");
  await page.locator("#ros-angular-effort").fill("2.4");
  await page.locator("#ros-inertia").check();
  await page.locator("#ros-preview").click();
  await expect(page.locator("#ros-apply")).toBeDisabled();
  await page.locator('[data-bound="upper"]').fill("1.2");
  await page.locator("#ros-preview").click();
  await page.locator("#ros-apply").click();
  await expect(page.locator("#ros-dialog")).toBeHidden();
  await expect(page.locator("#ros-open")).toBeEnabled();
  const m = await page.evaluate(() => window.techabj.inspect());
  expect(m.joints[0]).toMatchObject({
    lower: -1,
    upper: 1.2,
    velocity: 1,
    effort: 2.4,
  });
  expect(m.ros2.errors).toEqual([]);
});
function tetra(offset) {
  const v = [
    [0, 0, 0],
    [20, 0, 0],
    [0, 10, 0],
    [0, 0, 5],
  ].map(([x, y, z]) => [x + offset, y, z].join(" "));
  const faces = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [0, 3, 2],
  ];
  const facets = faces.map((ids) =>
    [
      "facet normal 0 0 1",
      "outer loop",
      ...ids.map((i) => "vertex " + v[i]),
      "endloop",
      "endfacet",
    ].join("\n"),
  );
  return Buffer.from(
    ["solid fixture", ...facets, "endsolid fixture", ""].join("\n"),
  );
}
test("two STLs without URDF become a joint chain through a reviewable agent plan", async ({
  page,
}) => {
  await page.goto("/?blank=1");
  await page.locator("#file-picker").setInputFiles(
    [0, 50].map((x) => ({
      name: "part-" + x + ".stl",
      mimeType: "model/stl",
      buffer: tetra(x),
    })),
  );
  await expect(page.locator("#ros-open")).toBeEnabled();
  const original = await page.evaluate(() => window.techabj.inspect());
  expect(original.links[2].visualBounds.center[0]).toBeCloseTo(0.06);
  expect(original.links[2].visualBounds.size[1]).toBeCloseTo(0.01);
  expect(original.joints[1].type).toBe("fixed");
  expect(JSON.stringify(original)).not.toContain(".stl");
  const plan = await page.evaluate(() => window.techabj.draft());
  expect(plan.preserveAssembly).toBe(true);
  plan.joints = [
    {
      name: "part_02_mount",
      type: "revolute",
      parent: "part_01",
      axis: [0, 0, -1],
      xyz: [0.05, 0, 0],
      lower: -0.5,
      upper: 0.5,
      velocity: 1.2,
      effort: 5,
    },
  ];
  plan.masses = [{ name: "part_02", kg: 0.1 }];
  const preview = await page.evaluate(
    (plan) => window.techabj.preview(plan),
    plan,
  );
  expect(preview.ros2.errors).toEqual([]);
  expect(
    preview.changes.some((c) => c.field === "collision[0].origin.xyz"),
  ).toBe(true);
  await page.locator("#ros-apply").click();
  await expect(page.locator("#ros-dialog")).toBeHidden();
  await expect(page.locator("#ros-open")).toBeEnabled();
  const current = await page.evaluate(() => window.techabj.inspect());
  expect(current.links[2].visualBounds.center[0]).toBeCloseTo(0.01);
  expect(current.links[2].centerOfMass[0]).toBeCloseTo(0.01);
  expect(current.joints[1]).toMatchObject(plan.joints[0]);
  expect(current.analysis.workspace.selected).toBe("part_02");
  const pkg = await archive(page, () =>
    page.evaluate(() => window.techabj.exportRos2()),
  );
  const description = strFromU8(
    pkg["mesh_assembly_description/urdf/robot.urdf"],
  );
  expect(description).toContain('xyz="-0.05 0 0"');
  expect(Object.keys(pkg).filter((k) => k.endsWith(".stl"))).toHaveLength(2);
  await page.locator("#undo-config").click();
  await expect(page.locator("#source-editor")).not.toHaveValue(/revolute/);
  await page.locator('.tree-row.joint[data-joint="part_02_mount"]').click();
  await page.locator("#joint-type").selectOption("prismatic");
  await expect(page.locator("#connection-lower")).toHaveValue("");
  await page.locator("#connection-lower").fill("0");
  await page.locator("#connection-upper").fill("0.01");
  await page
    .locator('#inspector-content input[data-origin="xyz"]')
    .first()
    .fill("0.05");
  await page.locator("#joint-connection-apply").click();
  await expect(page.locator("#source-editor")).toHaveValue(/prismatic/);
  const manual = await page.evaluate(() => window.techabj.inspect());
  expect(manual.links[2].visualBounds.center[0]).toBeCloseTo(0.01);
  expect(manual.joints[1]).toMatchObject({
    lower: 0,
    upper: 0.01,
    effort: null,
    velocity: null,
  });
});
