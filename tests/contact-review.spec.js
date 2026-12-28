import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const { homepage, version } = JSON.parse(
  await readFile("package.json", "utf8"),
);
const block = '<geometry><box size="0.06 0.06 0.06"/></geometry>';
const slider = (name, sign) => `
  <link name="${name}"><visual>${block}</visual><collision>${block}</collision></link>
  <joint name="move_${name}" type="prismatic">
    <origin xyz="${-sign * 0.15} 0 0"/>
    <parent link="base"/><child link="${name}"/><axis xyz="${sign} 0 0"/>
    <limit lower="0" upper="0.20" effort="2" velocity="0.1"/>
  </joint>`;
// Each independent slide stops short of the other's home position. The pair
// overlaps only under combined motion, which must not be replayed on selection.
const model = `<robot name="slides"><link name="base"/>${slider("left", 1)}${slider("right", -1)}</robot>`;

test("combined contact readings select either link without changing the pose", async ({
  page,
}) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/?blank=1");
  await expect(page.locator("#contact-review")).toBeHidden();
  await page.locator("#file-picker").setInputFiles({
    name: "pair.urdf",
    mimeType: "application/xml",
    buffer: Buffer.from(model),
  });
  await expect(page.locator("#configuration-state")).toHaveText("已自动配置", {timeout:45000});
  const inspect = () => page.evaluate(() => window.techabj.inspect());
  const before = await inspect();
  const work = before.analysis.workspace;
  expect(work.engine).toBe("worker");
  expect(work.firstContacts).toHaveLength(1);
  const contact = work.firstContacts[0];
  expect(contact.count).toBeGreaterThan(0);
  expect(contact.count + work.safeCount).toBe(128);
  expect(
    contact.pose.move_left[0] + contact.pose.move_right[0],
  ).toBeGreaterThanOrEqual(0.24);
  expect(before.analysis.ranges.map((r) => r.applied)).toEqual([null, null]);
  const panel = page.locator("#contact-review");
  await panel.locator(":scope > summary").click();
  await panel.locator("section summary").click();
  await expect(panel.locator("dd")).toHaveCount(2);
  await expect(panel.locator("dd").first()).toContainText(" m");
  await page.locator("#part-search").fill("unused");
  for (const name of ["left", "right"]) {
    await panel.getByRole("button", { name, exact: true }).click();
    await expect(page.locator("#link-rename")).toHaveValue(name);
    await expect(page.locator(".link-row.selected")).toHaveAttribute(
      "data-name",
      name,
    );
    await expect(page.locator(".link-row.selected")).toBeVisible();
    expect((await inspect()).pose).toEqual(before.pose);
  }
  await page.locator("#inspector-link-visibility").click();
  await page.locator("#language-toggle").click();
  await expect(panel).toContainText("Combined contacts");
  await expect(panel.locator("dd").first()).toBeVisible();
  await panel.getByRole("button", { name: "right", exact: true }).click();
  await expect(page.locator("#inspector-link-visibility")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect((await inspect()).revision).toBe(before.revision);
  await page.locator("#link-rename").fill("right_new");
  await page.locator("#apply-link-name").click();
  await expect(panel).toBeHidden();
  expect((await inspect()).analysis.workspace).toBeUndefined();
  expect(errors).toEqual([]);
});

test("About loads the local Vekiro logo and matches the build in both languages", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto("/?blank=1");
  for (const text of ["下载与更新", "Releases"]) {
    await page.locator("#about-button").click();
    await expect(page.locator("#info-kicker")).toContainText(version);
    const info = page.locator("#info-content");
    await expect(info).toContainText("理工阿白菌");
    await expect(info).toContainText(text);
    await expect(info.locator(".about-links a").first()).toHaveAttribute(
      "href",
      homepage,
    );
    await expect(info.locator(".about-links a").nth(1)).toHaveAttribute(
      "href",
      homepage + "/releases/latest",
    );
    await expect(info.locator(".about-logo")).toHaveJSProperty(
      "naturalWidth",
      2172,
    );
    expect(
      await info.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await page.locator("#close-info").click();
    await page.locator("#theme-toggle").click();
    await page.locator("#language-toggle").click();
  }
});
