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
  await page.locator("#record-picker").setInputFiles({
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
  await page.locator("#record-picker").setInputFiles({
    name: "mixed.jsonl",
    mimeType: "application/json",
    buffer: Buffer.from(
      rows.map((s) => JSON.stringify({ ts: 1000, ...s })).join("\n") + "\nbad",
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
test("ROS 2 CDR matches late metadata by receive stamp independently of bag time", async ({
  page,
}) => {
  const { McapWriter } = await import("@mcap/core");
  const { CdrWriter } = await import("@foxglove/cdr");
  const chunks = [];
  let size = 0n;
  const writer = new McapWriter({
    writable: {
      position: () => size,
      async write(data) {
        chunks.push(Buffer.from(data));
        size += BigInt(data.length);
      },
    },
  });
  await writer.start({ profile: "ros2", library: "synthetic" });
  async function channel(topic, name) {
    const schemaId = await writer.registerSchema({
      name,
      encoding: "ros2msg",
      data: new Uint8Array(),
    });
    return writer.registerChannel({
      topic,
      schemaId,
      messageEncoding: "cdr",
      metadata: new Map(),
    });
  }
  const imu = await channel("/t1/imu/back/data_raw", "sensor_msgs/msg/Imu");
  const timing = await channel("/t1/timing", "std_msgs/msg/String");
  const epoch = 1790000000000000000n;
  async function put(channelId, sequence, data) {
    const logTime = epoch + BigInt(sequence) * 100000000n;
    await writer.addMessage({
      channelId,
      sequence,
      logTime,
      publishTime: logTime,
      data,
    });
  }
  for (const i of [0, 1]) {
    const frame = new CdrWriter()
      .int32(1790000000)
      .uint32(123456789 + 10000000 * i)
      .string("imu_back");
    for (let k = 0; k < 37; k++) frame.float64(k === 27 ? 9.81 : 0);
    await put(imu, i, frame.data);
  }
  for (const i of [1, 0]) {
    const meta = {
      id: "back",
      host_ns: String(epoch + 123456789n + 10000000n * BigInt(i)),
      seq: i * 3,
      t_us: i * 10000,
    };
    await put(timing, 3 - i, new CdrWriter().string(JSON.stringify(meta)).data);
  }
  await writer.end();
  await page.click("#studio-devices");
  await page
    .locator("#record-picker")
    .setInputFiles({
      name: "ros.mcap",
      mimeType: "application/octet-stream",
      buffer: Buffer.concat(chunks),
    });
  await expect(page.locator("#studio-valid")).toHaveText("1 / 5");
  const report = JSON.parse(await download(page, "studio-report"));
  expect(report.span_ms).toBe(10);
  expect(report.tracks[0]).toMatchObject({
    clockSamples: 2,
    missing: 2,
    count: 2,
    hz: 100,
  });
});
