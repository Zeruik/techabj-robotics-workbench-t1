import { test, expect } from "@playwright/test";

test("Draft updates geometry, switches render scale and loads the selected size", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?draft=1");
  const panel = page.locator(".draft-studio");
  await expect(panel).toContainText("32.64 kg");
  const canvas = panel.locator("canvas");
  const width = () => canvas.evaluate((c) => c.width);
  await expect.poll(width).toBeGreaterThan(100);
  const full = await width();
  await panel.locator(".render-scale select").selectOption("fast");
  const slider = panel.locator("input").first();
  // Capture short-lived buffer changes even on slow software-rendered CI.
  await canvas.evaluate((c) => {
    c.dataset.minimum = String(c.width);
    new MutationObserver((records) => {
      c.dataset.minimum = String(
        Math.min(
          Number(c.dataset.minimum),
          c.width,
          ...records.map((r) => Number(r.oldValue)),
        ),
      );
    }).observe(c, { attributeFilter: ["width"], attributeOldValue: true });
  });
  await slider.fill("300");
  await expect(panel).toContainText("34.36 kg");
  await expect
    .poll(async () => Number(await canvas.getAttribute("data-minimum")))
    .toBeLessThan(full);
  await expect.poll(width).toBe(full);
  await panel.locator(".draft-controls select").selectOption({ index: 1 });
  await expect(panel).toContainText("10.61 N·m");
  await panel.locator("[data-apply]").click();
  await expect(page.locator("#robot-label")).toHaveText(
    "Draft_Cheetah_300_230",
  );
  await expect(page.locator("#viewport .render-scale select")).toHaveValue(
    "fast",
  );
  await expect(page.locator("#robot-summary")).toHaveText(
    "21 links · 20 joints",
  );
  expect(errors).toEqual([]);
});
