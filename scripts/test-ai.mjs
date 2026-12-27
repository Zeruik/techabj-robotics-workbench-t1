import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";

async function offlineExports(page) {
  const ctx = page.context();
  await ctx.setOffline(true);
  try {
    for (const button of ["#save-project", "#ros-download"]) {
      if (button === "#ros-download") await page.locator("#ros-open").click();
      const pending = page.waitForEvent("download", { timeout: 60000 });
      await page.locator(button).click();
      const downloaded = await pending;
      const files = unzipSync(readFileSync(await downloaded.path()));
      const paths = Object.keys(files);
      assert.equal(
        paths.filter((path) => path.endsWith(".dae") && files[path].length > 0)
          .length,
        7,
      );
      if (button === "#ros-download") {
        assert.ok(files["go2_description/LICENSE"]?.length);
        await page.locator("#ros-close").click();
      } else assert.ok(files["project.json"]?.length);
    }
  } finally {
    await ctx.setOffline(false);
  }
  console.log("Go2 offline save and ROS 2 export passed");
}

export async function testAI(page, platform) {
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
    await expect(page).toHaveTitle("TECHABJ T1 Robotics Workbench");
    await expect(page.locator("#save-project")).toHaveText("Save project");
    await expect(page.locator("#scan-results")).not.toContainText("载入姿态");
    await expect(page.locator("#integration-status")).toContainText("Automatic configuration");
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
    await expect(page).toHaveTitle("TECHABJ T1 机器人工作台");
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
