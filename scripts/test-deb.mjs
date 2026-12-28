import {testStudio} from "./test-studio.mjs";
import {testAI} from "./test-ai.mjs";
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { request } from "node:http";
import assert from "node:assert/strict";

assert.notEqual(process.getuid(), 0);
const errors = [];
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader"],
});
const exportsDir = ".runtime/linux-exports";
mkdirSync(exportsDir, { recursive: true });

async function session(mode, check) {
  const child = spawn("/usr/bin/techabj-t1", ["--no-browser", ...mode], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const finished = once(child, "exit");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  try {
    const [chunk] = await once(child.stdout, "data", {
      signal: AbortSignal.timeout(10000),
    });
    const url = chunk.toString().split("\n")[0];
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//);
    const origin = new URL(url).origin;
    const status = (path, headers = {}, method = "GET") =>
      new Promise((resolve, reject) => {
        request(origin + path, { headers, method }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on("error", reject)
          .end();
      });
    assert.equal(await status("/", { Host: "other.invalid" }), 403);
    assert.equal(await status("/", { Origin: "https://other.invalid" }), 403);
    assert.equal(await status("/assets/"), 404);
    assert.equal(await status("/etc/passwd"), 404);
    assert.equal(await status("/", {}, "POST"), 501);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("**/*", (route) => {
      const address = route.request().url();
      if (address.startsWith(origin + "/") || /^(data|blob):/.test(address))
        return route.continue();
      errors.push("Nonlocal request");
      return route.abort();
    });
    await page.goto(url);
    await check(page);
    assert.deepEqual(errors, []);
  } finally {
    child.kill("SIGINT");
    await page.close();
    assert.deepEqual(await finished, [0, null]);
  }
}

async function exportModel(page, name) {
  await page.locator("#ros-open").click();
  await expect(page.locator("#kit-system")).toHaveValue("humble");
  const download = page.waitForEvent("download", { timeout: 60000 });
  await page.locator("#ros-download").click();
  const zip = await download;
  assert.equal(zip.suggestedFilename(), name + "_description.zip");
  await zip.saveAs(exportsDir + "/" + zip.suggestedFilename());
  await page.locator("#ros-close").click();
  console.log("Exported", name);
}

try {
  await session(["--draft"], async (page) => {
    const panel = page.locator(".draft-studio");
    await expect(panel).toContainText("32.64 kg");
    await panel.locator("input").first().fill("300");
    await expect(panel).toContainText("34.36 kg");
    const canvas = panel.locator("canvas");
    assert.ok(await canvas.evaluate((c) => !!c.getContext("webgl2")));
    await expect
      .poll(async () => (await canvas.screenshot()).length)
      .toBeGreaterThan(6000);
    await panel.locator(".draft-controls select").selectOption({ index: 1 });
    await expect(panel).toContainText("10.61 N·m");
    await panel.locator("[data-apply]").click();
    await expect(page.locator("#robot-label")).toHaveText(
      "Draft_Cheetah_300_230",
    );
    console.log("Draft WebGL, dimensions, mass and torque passed");
  });
  await session([], async (page) => {
    await page.waitForFunction(
      () => window.techabj?.status().loaded && !window.techabj.status().busy,
      null,
      { timeout: 240000 },
    );
    const model = await page.evaluate(() => window.techabj.inspect());
    assert.equal(model.links.length, 42);
    await testStudio(page);
    await testAI(page,"Ubuntu");
    assert.equal(model.joints.length, 41);
    await exportModel(page, "go2");
    page.on("dialog", (dialog) => dialog.accept());
    for (const kind of ["exo", "rover", "rig"]) {
      await page.locator("#lab-open").click();
      await page.locator('[data-kind="' + kind + '"]').click();
      await page.locator("#lab-load").click();
      await expect(page.locator("#robot-label")).toHaveText("lab_" + kind);
      await exportModel(page, "lab_" + kind);
    }
  });
  await session(
    ["--lab"],
    async (page) => await expect(page.locator(".lab-dialog")).toBeVisible(),
  );
} finally {
  await browser.close();
}
