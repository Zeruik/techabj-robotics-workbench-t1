import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";

async function checkWorkbench(page) {
  const { homepage, version } = JSON.parse(readFileSync("package.json"));
  await page.locator("#about-button").click();
  await expect(page.locator("#info-kicker")).toContainText(version);
  await expect(page.locator(".about-logo")).toHaveJSProperty(
    "naturalWidth",
    2172,
  );
  await expect(page.locator(".about-links a").first()).toHaveAttribute(
    "href",
    homepage,
  );
  await page.locator("#close-info").click();
  const model = await page.evaluate(() => window.techabj.inspect());
  const { safeCount, sampleCount, firstContacts, collisionCount } =
    model.analysis.workspace;
  assert.equal(safeCount + collisionCount, sampleCount);
  assert.equal(
    firstContacts.reduce((n, c) => n + c.count, 0),
    collisionCount,
  );
  assert.ok(collisionCount > 0);
  for (const hit of firstContacts) {
    for (const name of [hit.linkA, hit.linkB]) {
      assert.ok(model.links.some((link) => link.name === name));
    }
    assert.ok(hit.firstSample >= 1 && hit.firstSample <= sampleCount);
    assert.deepEqual(
      Object.keys(hit.pose).sort(),
      Object.keys(model.pose).sort(),
    );
    assert.ok(
      Object.values(hit.pose).every((values) => values.every(Number.isFinite)),
    );
  }
  const review = page.locator("#contact-review");
  await expect(review).toBeVisible();
  await review.locator(":scope > summary").click();
  await expect(review.locator("section")).toHaveCount(firstContacts.length);
  await review.locator("section summary").first().click();
  await expect(review.locator("dd")).toHaveCount(
    Object.keys(model.pose).length,
  );
  await review.locator(":scope > summary").click();
  console.log("Vekiro About and Go2 contact report passed", {
    safeCount,
    sampleCount,
    collisionCount,
  });
}

async function checkLegacyExport(page, project) {
  // Do not prime the Go2 cache by loading the example on the second page.
  const context = await page.context().browser().newContext();
  const blank = await context.newPage();
  try {
    const origin = new URL(page.url()).origin;
    await context.route("**/*", (route) => {
      const url = route.request().url();
      return url.startsWith(origin + "/") || /^(data|blob):/.test(url)
        ? route.continue()
        : route.abort();
    });
    await blank.goto(origin + "/?blank=1");
    await blank.waitForFunction(() => !!window.techabj);
    await context.setOffline(true);
    await blank.locator("#project-picker").setInputFiles({
      name: "techabj-t1.urdfw",
      mimeType: "application/zip",
      buffer: project,
    });
    await blank.waitForFunction(
      () => window.techabj.status().loaded && !window.techabj.status().busy,
      null,
      { timeout: 90000 },
    );
    const [download] = await Promise.all([
      blank.waitForEvent("download", { timeout: 90000 }),
      blank.evaluate(() => window.techabj.exportRos2()),
    ]);
    const exported = unzipSync(readFileSync(await download.path()));
    for (const file of ["LICENSE", "SOURCE.md"]) {
      assert.deepEqual(
        Buffer.from(exported["go2_description/" + file]),
        readFileSync("public/robots/unitree-go2/" + file),
      );
    }
    assert.equal(
      Object.keys(exported).filter((p) => p.endsWith(".dae")).length,
      7,
    );
  } finally {
    await context.close();
    await page.bringToFront();
  }
  console.log("Blank-tab offline project import and ROS 2 notices passed");
}

async function offlineExports(page) {
  let project;
  const ctx = page.context();
  await ctx.setOffline(true);
  try {
    for (const button of ["#save-project", "#ros-download"]) {
      if (button === "#ros-download") await page.locator("#ros-open").click();
      const pending = page.waitForEvent("download", { timeout: 60000 });
      await page.locator(button).click();
      const downloaded = await pending;
      const bytes = readFileSync(await downloaded.path());
      const files = unzipSync(bytes);
      const paths = Object.keys(files);
      assert.equal(
        paths.filter((path) => path.endsWith(".dae") && files[path].length > 0)
          .length,
        7,
      );
      if (button === "#ros-download") {
        assert.ok(files["go2_description/LICENSE"]?.length);
        const report = JSON.parse(
          Buffer.from(files["go2_description/workbench.json"]).toString("utf8"),
        );
        const inspected = await page.evaluate(() => window.techabj.inspect());
        assert.deepEqual(
          report.analysis.workspace.firstContacts,
          inspected.analysis.workspace.firstContacts,
        );
        await page.locator("#ros-close").click();
      } else {
        assert.ok(files["project.json"]?.length);
        project = bytes;
      }
    }
  } finally {
    await ctx.setOffline(false);
  }
  console.log("Go2 offline save and ROS 2 export passed");
  await checkLegacyExport(page, project);
}

export async function testAI(page, platform) {
  await checkWorkbench(page);
  const seen = [];
  const mock = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    seen.push({ body, headers: req.headers });
    if (req.url === "/redirect") {
      res.writeHead(307, { location: "/leak" });
      return res.end();
    }
    const msg = { type: "text", text: "<b>OK</b>" };
    if (req.url === "/plan") {
      const prompt = body.messages[0].content;
      const revision = JSON.parse(
        prompt.split("MODEL=")[1].split("\n")[0],
      ).revision;
      msg.text = JSON.stringify({
        version: 1,
        revision,
        masses: [{ name: "base", kg: 7.03 }],
      });
    }
    if (req.url === "/original") msg.text = "模型 导出 检查 <b>原文</b>";
    const reply =
      req.url === "/messages"
        ? { content: [msg] }
        : req.url === "/responses"
          ? {
              output: [
                { type: "message", content: [{ ...msg, type: "output_text" }] },
              ],
            }
          : { choices: [{ message: { content: msg.text } }] };
    res.end(JSON.stringify(reply));
  });
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  const base = "http://127.0.0.1:" + mock.address().port;
  const accept = (d) => d.accept();
  page.on("dialog", accept);
  const ui = (id) => page.locator("#ai-" + id);
  try {
    await ui("open").click();
    await expect(ui("system")).toContainText(platform);
    assert.equal(seen.length, 0);
    for (const [provider, path] of [
      ["OpenAI", "responses"],
      ["智谱 GLM", "chat"],
      ["DeepSeek", "chat"],
      ["Claude", "messages"],
      ["自定义", "chat"],
    ]) {
      await ui("provider").selectOption({ label: provider });
      assert.equal(await ui("protocol").inputValue(), path);
      await ui("url").fill(base + "/" + path);
      await expect(ui("key")).toHaveValue("");
      await ui("key").fill("fixture-only");
      await ui("model").fill("test");
      await ui("question").fill("test question");
      const n = seen.length;
      await ui("send").click();
      await expect(ui("status")).toHaveText("已收到回答");
      assert.equal(seen.length, n + 1);
      const { headers, body } = seen.at(-1);
      assert.equal(
        headers[path === "messages" ? "x-api-key" : "authorization"],
        path === "messages" ? "fixture-only" : "Bearer fixture-only",
      );
      if (path === "messages")
        assert.equal(headers["anthropic-version"], "2023-06-01");
      const text = body.input ?? body.messages[0].content;
      assert.ok(
        text.includes(platform) &&
          text.includes("test question") &&
          !text.includes("MODEL="),
      );
      await expect(ui("answer")).toHaveText("<b>OK</b>");
    }
    await ui("context").check();
    assert.match(await ui("review").textContent(), /MODEL=/);
    await ui("url").fill(base + "/redirect");
    await ui("key").fill("fixture-only");
    const n = seen.length;
    await ui("url").fill(base + "/chat");
    await ui("test").click();
    await expect(ui("status")).toHaveText("连接成功");
    await expect(ui("answer")).toHaveText("<b>OK</b>");
    assert.equal(seen.length, n + 1);
    assert.equal(seen.at(-1).body.messages[0].content, "Reply with OK.");
    await ui("close").click();
    await expect(ui("key")).toHaveValue("");
    await expect(ui("review")).toHaveText("");
    const origin = new URL(page.url()).origin;
    const api = origin + "/api/ask";
    const bad = await page.request.post(api, { data: {} });
    assert.equal(bad.status(), 403);
    const redirected = await page.request.post(api, {
      headers: { Origin: origin, "X-T1": "ask" },
      data: {
        endpoint: base + "/redirect",
        key: "",
        auth: "bearer",
        payload: { model: "mock" },
      },
    });
    assert.equal(redirected.status(), 502);
    assert.equal(seen.length, n + 2);
    const before = await page.evaluate(() => window.techabj.status().revision);
    await page.locator("#ros-open").click();
    await page.locator("#agent-panel summary").click();
    await ui("plan").click();
    await expect(ui("context")).toBeChecked();
    await ui("url").fill(base + "/plan");
    await ui("send").click();
    await expect(ui("status")).toHaveText("已收到回答");
    await ui("preview").click();
    await expect(page.locator("#ros-result")).toContainText("7.03");
    await expect(page.locator("#ros-apply")).toBeEnabled();
    await page.locator("#ros-close").click();
    assert.equal(
      await page.evaluate(() => window.techabj.status().revision),
      before,
    );
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1200, height: 660 });
    await page.locator("#theme-toggle").click();
    await page.locator("#language-toggle").click();
    await expect(page).toHaveTitle("Vekiro Robotics Workbench");
    await expect(page.locator("#save-project")).toHaveText("Save project");
    await expect(page.locator("#scan-results")).not.toContainText("载入姿态");
    await expect(page.locator("#integration-status")).toContainText(
      "Automatic configuration",
    );
    await expect(page.locator("#language-toggle")).toHaveText("中文");
    await ui("open").click();
    await expect(ui("send")).toHaveText("Send");
    await ui("url").fill("http://invalid.example");
    await ui("question").fill("模型");
    await ui("send").click();
    await expect(ui("status")).toContainText("HTTPS");
    await ui("url").fill(base + "/original");
    await ui("send").click();
    await expect(ui("answer")).toHaveText("模型 导出 检查 <b>原文</b>");
    assert.ok(seen.at(-1).body.messages[0].content.endsWith("模型"));
    await page.keyboard.press("Escape");
    await expect(page.locator("#t1-ai")).toBeHidden();
    await page.locator("#language-toggle").click();
    await expect(page).toHaveTitle("Vekiro 维刻机器人工作台");
    await page.locator("#theme-toggle").click();
    await page.setViewportSize(viewport);
    await offlineExports(page);
    console.log(
      platform,
      "AI protocols, privacy, redirect and origin guards passed",
    );
  } finally {
    page.off("dialog", accept);
    mock.closeAllConnections();
    mock.close();
  }
}
