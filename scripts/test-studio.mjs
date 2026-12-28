import { createSocket } from "node:dgram";
import { expect } from "@playwright/test";

export async function testStudio(page) {
  await page.click("#studio-devices");
  await page.click("#studio-connect");
  const stop = page.locator(".vk3-nav .major");
  await expect(stop).toBeVisible();
  const socket = createSocket("udp4");
  try {
    for (const id of [
      "back",
      "left_thigh",
      "left_shin",
      "right_thigh",
      "right_shin",
    ]) {
      const packet = JSON.stringify({
        id,
        seq: 1,
        t_us: 100,
        gyro: [0, 0, 0],
        accel: [0, 0, 9.81],
      });
      await new Promise((resolve, reject) =>
        socket.send(packet, 9751, "127.0.0.1", (err) =>
          err ? reject(err) : resolve(),
        ),
      );
    }
    await expect(page.locator(".vk3-actions small")).toHaveText(/^5\s/);
  } finally {
    socket.close();
    await stop.click();
  }
  await expect(page.locator("#studio-valid")).toHaveText("5 / 5");
  const result = page.waitForEvent("download", { timeout: 20000 });
  await page.click("#studio-export");
  expect((await result).suggestedFilename()).toMatch(/\.mcap$/);
  await page.click("#studio-demo");
  await page.click("#studio-gap");
  await expect(page.locator("#studio-valid")).toHaveText("4 / 5");
  await page.click("#studio-design");
}
