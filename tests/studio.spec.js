import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
const ids = ["back", "left_thigh", "left_shin", "right_thigh", "right_shin"];
async function download(page, id) {
  const wait = page.waitForEvent("download", { timeout: 20000 });
  await page.click("#" + id);
  return readFile(await (await wait).path());
}
test.beforeEach(async ({ page }) => {
  page.on("pageerror", (e) => {
    throw e;
  });
  page.on("dialog", (d) => d.accept());
  await page.goto("/?blank=1");
});
test("Five IMUs keep custom ROS topics and serial settings through reopen", async ({
  page,
}) => {
  await page.click("#studio-plan");
  await page.click("#studio-build");
  await page.click("#ros-open");
  await page.selectOption("#kit-system", "jazzy");
  await page.click("#ros-kit summary");
  for (const id of ids)
    await expect(
      page.locator('[data-frame="imu_' + id + '"] input[type=text]'),
    ).toHaveValue("/t1/imu/" + id + "/data_raw");
  const back = page.locator('[data-frame="imu_back"] input[type=text]');
  await back.fill("/local/back");
  await back.press("Tab");
  await page.click("#ros-close");
  await page.click("#studio-devices");
  await page.selectOption("#studio-baud", "921600");
  const config = JSON.parse(await download(page, "studio-gateway"));
  expect(config.imus.sort()).toEqual([...ids].sort());
  expect(config.imu_topics.back).toEqual("/local/back");
  await page.click("#studio-design");
  const buffer = await download(page, "save-project");
  await page.reload();
  await page
    .locator("#project-picker")
    .setInputFiles({ name: "five.urdfw", mimeType: "application/zip", buffer });
  await expect(page.locator("#model-name")).toHaveText("five.urdfw");
  await page.click("#studio-devices");
  await expect(page.locator("#studio-baud")).toHaveValue("921600");
  const again = JSON.parse(await download(page, "studio-gateway"));
  expect(again.imu_topics).toEqual(config.imu_topics);
  await page.click("#studio-design");
  await page.click("#ros-open");
  await expect(page.locator("#kit-system")).toHaveValue("jazzy");
  await expect(back).toHaveValue("/local/back");
});
test("Scrub, gap, MCAP round trip, responsive language", async ({ page }) => {
  await page.click("#studio-replay");
  const valid = page.locator("#studio-valid");
  await expect(valid).toHaveText("5 / 5");
  await page.click("#studio-gap");
  await expect(valid).toHaveText("4 / 5");
  const before = JSON.parse(await download(page, "studio-report"));
  const buffer = await download(page, "studio-export");
  await page
    .locator("#record-picker")
    .setInputFiles({
      name: "demo.mcap",
      mimeType: "application/octet-stream",
      buffer,
    });
  await expect(valid).toHaveText("5 / 5");
  const after = JSON.parse(await download(page, "studio-report"));
  expect(after.source).toBe("file");
  expect(after.tracks).toEqual(before.tracks);
  await page.click("#language-toggle");
  await page.setViewportSize({ width: 390, height: 760 });
  for (const id of ["review", "devices", "plan", "replay"]) {
    await page.click("#studio-" + id);
    await expect(page.locator(".vk3-body h2")).toHaveText(/^[A-Z]/);
    expect(
      await page
        .locator(".vk3-body")
        .evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThan(3);
  }
});
test("Time aligned multimodal data goes stale and private fields stay out of report", async ({
  page,
}) => {
  const jpeg = await page.evaluate(
    () =>
      document.createElement("canvas").toDataURL("image/jpeg").split(",")[1],
  );
  const rows = [
    ...ids.map((id) => ({
      id,
      gyro: [0, 0, 0],
      accel: [0, 0, 9.81],
      seq: 1,
      t_us: 1,
    })),
    { id: "camera", jpeg },
    { id: "scan", angle_min: -1, step: 1, scan: [1, 2, 3] },
    { id: "gps", lat: 12.345678, lon: 44 },
    { id: "terrain", label: "test-label" },
    { id: "left_knee", current_a: 2, ts: 3200 },
  ];
  await page.click("#studio-devices");
  await page
    .locator("#record-picker")
    .setInputFiles({
      name: "mixed.jsonl",
      mimeType: "application/json",
      buffer: Buffer.from(
        rows.map((s) => JSON.stringify({ ts: 1000, ...s })).join("\n") +
          "\nbad",
      ),
    });
  await expect(page.locator("#studio-valid")).toHaveText("5 / 5");
  await expect(page.locator(".vk3-media img")).toBeVisible();
  await expect(page.locator(".vk3-media svg")).toBeVisible();
  await expect(page.locator(".vk3-media")).not.toContainText("12.345678");
  const report = String(await download(page, "studio-report"));
  expect(JSON.parse(report).invalid).toBe(1);
  expect(report).not.toMatch(/12\.345678|test-label|jpeg/);
  await page.locator("#studio-time").press("End");
  await expect(page.locator("#studio-valid")).toHaveText("0 / 5");
  await expect(page.locator(".vk3-media img,.vk3-media svg")).toHaveCount(0);
});
