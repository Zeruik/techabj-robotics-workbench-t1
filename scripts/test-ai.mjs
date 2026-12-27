import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";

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
      data: { endpoint: base + "/redirect", key: "", auth: "bearer", payload: { model:"mock" } },
    });
    assert.equal(redirected.status(), 502);
    assert.equal(seen.length, n + 2);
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
