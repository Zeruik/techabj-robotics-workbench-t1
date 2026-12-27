import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
for (const [kind, count, streams] of [
  ["exo", 6, 3],
  ["rover", 2, 5],
  ["rig", 0, 6],
]) {
  test("ROS lab standalone " + kind, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("/?lab=1");
    await page.locator('[data-kind="' + kind + '"]').click();
    if (kind === "rig") {
      const z = page.locator(".lab-dims input").last();
      await z.fill("250");
      await page.locator("#lab-load").click();
      await expect(page.locator(".lab-error")).toContainText("90 mm");
      await z.fill("520");
    }
    await page.locator("#lab-load").click();
    await expect(page.locator("#robot-label")).toHaveText("lab_" + kind);
    await page.locator("#ros-open").click();
    await expect(page.locator("#kit-system")).toHaveValue("humble");
    await page.locator("#kit-system").selectOption("jazzy");
    await page.locator("#ros-kit summary").click();
    await expect(page.locator(".kit-joints div")).toHaveCount(count);
    await expect(page.locator(".kit-streams label")).toHaveCount(streams);
    const first = page.locator(".kit-streams input[type=text]").first();
    await first.fill("/tf");
    await page.locator("#ros-download").click();
    await expect(page.locator("#ros-result")).toContainText(
      "Invalid or duplicate",
    );
    await first.fill("/custom/topic");
    const pending = page.waitForEvent("download");
    await page.locator("#ros-download").click();
    const archive = unzipSync(await readFile(await (await pending).path()));
    const read = (n) => strFromU8(archive["lab_" + kind + "_description/" + n]);
    expect(JSON.parse(read("config/topics.json")).topics[0].topic).toBe(
      "/custom/topic",
    );
    expect(read("tools/preview.bash")).toContain(":-jazzy");
    expect(read("config/joints.csv").trim().split("\n")).toHaveLength(
      count + 1,
    );
    expect(read("README.md")).toContain("Ubuntu 24.04");
    expect(errors).toEqual([]);
  });
}
