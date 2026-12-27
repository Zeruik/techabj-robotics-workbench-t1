import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

test("opening index.html directly explains how to launch the local app", async ({
  page,
}) => {
  await page.goto(pathToFileURL(resolve("index.html")).href);
  await expect(page.locator("#file-open-warning")).toBeVisible();
  await expect(page.locator("#file-open-warning")).toContainText("启动.bat");
  await expect(page.locator(".app-shell")).toBeHidden();
});

test("small screens retain all key controls without horizontal overflow", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/?blank=1");
  await expect(page.locator("#viewport canvas")).toBeVisible();
  for (const [width, height] of [
    [390, 844],
    [600, 900],
    [800, 900],
    [1024, 768],
  ]) {
    await page.setViewportSize({ width, height });
    await expect
      .poll(() =>
        page.locator("#viewport canvas").evaluate((canvas) => {
          const box = canvas.getBoundingClientRect();
          return Math.max(
            Math.abs(canvas.width - box.width),
            Math.abs(canvas.height - box.height),
          );
        }),
      )
      .toBeLessThanOrEqual(2);
    for (const id of [
      "configure-all",
      "scan-all",
      "scan-tcp",
      "help-button",
      "about-button",
      "theme-toggle",
      "language-toggle",
    ])
      await expect(page.locator(`#${id}`)).toBeVisible();
    const dimensions = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
    }));
    expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
    expect(dimensions.body).toBeLessThanOrEqual(dimensions.viewport);
  }
  expect(errors).toEqual([]);
});

test("official Unitree Go2 loads and completes joint and 6D safety scans", async ({
  page,
}) => {
  // CI renders the Go2 meshes in software and runs two scans.
  if (process.env.CI) test.setTimeout(360_000);
  const pageErrors = [];
  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
    console.log("BROWSER PAGE ERROR:", error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error")
      console.log("BROWSER CONSOLE ERROR:", message.text());
  });
  page.on("requestfailed", (request) =>
    console.log("REQUEST FAILED:", request.url(), request.failure()?.errorText),
  );
  await page.goto("/");
  await expect(page.locator("#robot-summary")).toHaveText(
    "42 links · 41 joints",
    { timeout: 30_000 },
  );
  await expect(page.locator("#status-message")).toContainText("自动扫描完成", {
    timeout: 180_000,
  });
  await expect(page.locator("#configuration-state")).toHaveText(
    /已自动配置|已配置/,
  );
  await expect(page.locator("#validation-summary")).toContainText(
    "零质量固定坐标系",
  );
  await expect(page.locator("#integration-card")).toBeVisible();
  const desktop = page.viewportSize();
  for (const [width, height] of [
    [390, 740],
    [768, 640],
    [851, 550],
    [960, 540],
    [1366, 768],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator("#cancel-scan")).toBeHidden();
    await page.locator('.link-row[data-name="FL_thigh"]').click();
    await expect(page.locator("#link-rename")).toHaveValue("FL_thigh");
    const sizes = await page.evaluate(() => ({
      tree: document.querySelector("#structure-tree").clientHeight,
      panel: document.querySelector("#inspector-content").clientHeight,
      canvas: document.querySelector("#viewport").clientHeight,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    expect(sizes.tree).toBeGreaterThanOrEqual(130);
    expect(sizes.panel).toBeGreaterThanOrEqual(130);
    expect(sizes.canvas).toBeGreaterThanOrEqual(150);
    expect(sizes.overflow).toBeLessThanOrEqual(0);
    await page.locator("#source-tab").click();
    await page.locator("#back-to-view").click();
    await expect(page.locator("#source-panel")).toBeHidden();
  }
  await page.setViewportSize(desktop);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator("#integration-receipt")).toContainText(
    /自动写入 \d+ 个候选关节范围/,
  );
  await page.locator("#confirm-integration").click();
  await expect(page.locator("#integration-options")).toBeVisible();
  await page
    .locator("#integration-ros-target")
    .fill("ROS 2 Jazzy + Ubuntu 24.04");
  await page.locator("#integration-gazebo-target").fill("Gazebo Harmonic");
  await page.locator("#integration-vision-mode").selectOption("stereo");
  await page.locator("#integration-sonar").check();
  await page.locator("#integration-rl").check();
  await page.locator("#generate-integration").click();
  await expect(page.locator("#integration-output")).toBeVisible();
  await expect(page.locator("#integration-preview")).toHaveValue(
    /ROS 2 Jazzy[\s\S]*Gazebo Harmonic[\s\S]*双目视觉与深度[\s\S]*超声波 \/ 声呐测距[\s\S]*强化学习环境接口/,
  );
  await page.evaluate(() => {
    window.__copiedText = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedText = text;
        },
      },
    });
  });
  await page.locator("#copy-integration").click();
  await expect
    .poll(() => page.evaluate(() => window.__copiedText))
    .toContain("## 5. 可复制提示词");
  expect(await page.evaluate(() => window.__copiedText)).toContain(
    "组合干涉样本 2 / 128",
  );
  const guideDownload = page.waitForEvent("download");
  await page.locator("#download-integration").click();
  expect((await guideDownload).suggestedFilename()).toBe(
    "Vekiro-ROS-Gazebo-PyTorch-实施指南.md",
  );

  const report = await page.locator("#scan-results").innerText();
  const jointLines = report
    .split("\n")
    .filter((line) => /\((revolute|continuous)\):/.test(line));
  expect(jointLines).toHaveLength(12);
  for (const axis of ["X:", "Y:", "Z:", "Roll:", "Pitch:", "Yaw:"])
    expect(report).toContain(axis);
  expect(report).toContain("FL_hip_joint");
  expect(report).toContain("RR_calf_joint");

  const eye = page.locator(".visibility-toggle").first();
  await eye.click();
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  await eye.click();
  await expect(eye).toHaveAttribute("aria-pressed", "true");

  await page.locator('.tree-row.link-row[data-name="base"]').click();
  const inspectorEye = page.locator("#inspector-link-visibility");
  await expect(inspectorEye).toBeVisible();
  await inspectorEye.click();
  await expect(
    page.locator('.tree-row.link-row[data-name="base"] .visibility-toggle'),
  ).toHaveAttribute("aria-pressed", "false");
  await inspectorEye.click();
  await expect(
    page.locator('.tree-row.link-row[data-name="base"] .visibility-toggle'),
  ).toHaveAttribute("aria-pressed", "true");

  const canvas = page.locator("#viewport canvas");
  const canvasBounds = await canvas.boundingBox();
  await canvas.click({
    position: { x: canvasBounds.width / 2, y: canvasBounds.height / 2 },
  });
  await expect(page.locator(".tree-row.link-row.selected")).toHaveCount(1);

  await page.locator("#help-button").click();
  await expect(page.locator("#info-content")).toContainText("关节安全范围");
  await page.locator("#close-info").click();
  await page.locator("#language-toggle").click();
  await page.locator("#about-button").click();
  await expect(page.locator("#info-content")).toContainText("理工阿白菌");
  await expect(page.locator("#info-content")).toContainText(
    "Copyright © 2026 TechABJ",
  );
  await page.locator("#close-info").click();
  await page.locator("#language-toggle").click();
  await expect(page.locator("#help-button")).toHaveText("帮助");
  await page.locator("#theme-toggle").click();
  await expect(page.locator("body")).toHaveClass(/light-mode/);
  await page.locator("#theme-toggle").click();
  await expect(page.locator("body")).not.toHaveClass(/light-mode/);

  await page.locator("#source-tab").click();
  await expect(page.locator("#source-panel")).toBeVisible();
  await page.locator("#source-editor").evaluate((el) => {
    el.value += "\n<!-- unsaved test edit -->";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#source-dirty")).toContainText("未应用修改");
  await page.locator("#back-to-view").click();
  await expect(page.locator("#source-panel")).toBeHidden();
  await expect(page.locator("#source-editor")).toHaveValue(/unsaved test edit/);

  await page.locator('.tree-row.joint[data-joint="FL_hip_joint"]').click();
  const timelineLengthBeforePose = await page
    .locator("#configuration-timeline .timeline-step")
    .count();
  const slider = page.locator("#joint-range");
  await slider.evaluate((el) => {
    el.value = String(
      Number(el.min) + (Number(el.max) - Number(el.min)) * 0.49,
    );
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(
    page.locator("#configuration-timeline .timeline-step"),
  ).toHaveCount(timelineLengthBeforePose + 1, { timeout: 5_000 });
  const changedAngle = await page.locator("#joint-number").innerText();
  await page.locator("#undo-config").click();
  await expect(page.locator("#joint-number")).toHaveText("0.000");
  await page.locator("#redo-config").click();
  await expect(page.locator("#joint-number")).toHaveText(changedAngle);

  await expect(
    page.locator("#configuration-timeline .timeline-step").last(),
  ).toContainText(/FL_hip_joint/);
  await page.locator("#configuration-timeline .timeline-step").last().click();
  await expect(page.locator("#joint-number")).toHaveText(changedAngle);
  expect(pageErrors).toEqual([]);
});

test("generic imported URDF auto-scans and stops at a colliding pose", async ({
  page,
}) => {
  const urdf = `<?xml version="1.0"?><robot name="T1_collision_fixture">
    <link name="base"><collision><geometry><box size="0.06 0.06 0.06"/></geometry></collision></link>
    <link name="arm"><visual><geometry><box size="0.08 0.08 0.08"/></geometry></visual><collision><geometry><box size="0.08 0.08 0.08"/></geometry></collision></link>
    <link name="obstacle"><visual><geometry><box size="0.08 0.08 0.08"/></geometry></visual><collision><geometry><box size="0.08 0.08 0.08"/></geometry></collision></link>
    <joint name="arm_slide" type="prismatic"><parent link="base"/><child link="arm"/><axis xyz="1 0 0"/><limit lower="0" upper="0.25" effort="1" velocity="1"/></joint>
    <joint name="obstacle_mount" type="fixed"><origin xyz="0.20 0 0"/><parent link="base"/><child link="obstacle"/></joint>
  </robot>`;
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/?blank=1");
  await page.locator("#file-picker").setInputFiles({
    name: "collision-fixture.urdf",
    mimeType: "application/xml",
    buffer: Buffer.from(urdf),
  });
  await expect(page.locator("#robot-summary")).toHaveText("3 links · 2 joints");
  await expect(page.locator("#status-message")).toContainText("自动扫描完成", {
    timeout: 45_000,
  });
  const report = await page.locator("#scan-results").innerText();
  expect(report).toContain("arm_slide (prismatic):");
  expect(report).toContain("X:");
  await page.locator('.tree-row.link-row[data-name="arm"]').click();
  await page.locator('.linked-joint-scan[data-joint="arm_slide"]').click();
  await expect(page.locator("#joint-scan-result")).toContainText("arm_slide:", {
    timeout: 20_000,
  });
  await expect(page.locator("#scan-results")).toContainText("选中关节安全范围");
  await page.locator('[data-limit="velocity"]').check();
  await page.locator('[data-limit-input="velocity"]').fill("1.5");
  await page.locator('[data-limit-input="velocity"]').dispatchEvent("change");
  await expect(page.locator("#source-editor")).toHaveValue(/velocity="1.5"/);
  await page.locator('.axis-preset[data-axis="0,1,0"]').click();
  await expect(page.locator("#source-editor")).toHaveValue(/xyz="0 1 0"/);
  await page.locator('.tree-row.link-row[data-name="arm"]').click();
  await page.locator("#link-rename").fill("arm_v2");
  await page.locator("#apply-link-name").click();
  await expect(
    page.locator('.tree-row.link-row[data-name="arm_v2"]'),
  ).toBeVisible();
  await page.locator("#reset-link-name").click();
  await expect(
    page.locator('.tree-row.link-row[data-name="arm"]'),
  ).toBeVisible();
  await page.locator("#link-opacity").fill("0.5");
  await expect(page.locator("#link-opacity-value")).toHaveText("50%");
  await page.locator("#reset-link-opacity").click();
  await expect(page.locator("#link-opacity-value")).toHaveText("100%");
  await page.locator(".mass-settings summary").click();
  await page.locator("#total-mass").fill("5");
  await page.locator("#distribute-mass").click();
  await expect(page.locator("#mass-result")).toContainText("5 kg");
  await expect(page.locator("#source-editor")).toHaveValue(/<mass value=/);

  await page.locator('.tree-row.joint[data-joint="arm_slide"]').click();
  await page.locator('.axis-preset[data-axis="1,0,0"]').click();
  await page.locator("#source-tab").click();
  const initialXml = await page.locator("#source-editor").inputValue();
  const expandedXml = initialXml.replace(
    /(joint name="arm_slide"[\s\S]*?<limit[^>]*upper=")[^"]+/,
    "$10.25",
  );
  await page.locator("#source-editor").fill(expandedXml);
  await page.locator("#apply-source").click();
  await expect(page.locator("#source-panel")).toBeHidden();
  await page.locator('.tree-row.joint[data-joint="arm_slide"]').click();
  const slider = page.locator("#joint-range");
  await slider.evaluate((el) => {
    el.value = "0.2";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#joint-number")).toHaveText("0.000");
  await expect(page.locator("#status-message")).toContainText("干涉停测");
  await page.locator("#error-drawer summary").click();
  await expect(page.locator("#error-log-list li")).toHaveCount(1);
  await expect(page.locator("#error-log-list time").first()).toHaveAttribute(
    "datetime",
  );
  await page.locator("#scan-tcp").click();
  await expect(page.locator("#cancel-scan")).toBeVisible();
  await page.locator("#cancel-scan").click();
  await expect(page.locator("#status-message")).toContainText(
    "扫描已手动停止",
    { timeout: 5_000 },
  );
  expect(pageErrors).toEqual([]);
});
