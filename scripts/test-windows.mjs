import {testStudio} from "./test-studio.mjs";
import {testAI} from "./test-ai.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync, strFromU8 } from "fflate";
import { chromium } from "@playwright/test";

process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
assert.equal(process.platform, "win32");
const { version } = JSON.parse(readFileSync("package.json"));
const name = "Vekiro-v" + version + "-windows-x64";
const archive = resolve(process.argv[2] || ".release/windows/" + name + ".zip");
const bytes = readFileSync(archive);
const hash = (b) => createHash("sha256").update(b).digest("hex");
assert.equal(
  readFileSync(join(dirname(archive), "SHA256SUMS.txt"), "utf8").trim(),
  hash(bytes) + "  " + name + ".zip",
);
const contents = unzipSync(bytes);
const manifest = JSON.parse(strFromU8(contents[name + "/manifest.json"]));
assert.equal(manifest.version, version);
assert.equal(manifest.name, name);
const expected = [
  "Vekiro.exe",
  "START-HERE.txt",
  "LICENSE.txt",
  "licenses/Draft.txt",
  "licenses/Studio.txt",
  "licenses/Go.txt",
  "licenses/Go-patents.txt",
  "licenses/Unitree-Go2.txt",
  "licenses/Unitree-source.md",
  "licenses/urdf-loader.txt",
  "licenses/urdf-loader-notice.txt",
  "licenses/three.txt",
  "licenses/three-mesh-bvh.txt",
  "licenses/fflate.txt",
];
assert.deepEqual(Object.keys(manifest.files).sort(), expected.sort());
assert.deepEqual(
  Object.keys(contents).sort(),
  [...expected, "manifest.json"].map((f) => name + "/" + f).sort(),
);
mkdirSync(".runtime", { recursive: true });
const temp = mkdtempSync(resolve(".runtime/解压 测试-"));
const root = join(temp, name);
for (const [p, b] of Object.entries(contents)) {
  if (!p.endsWith("/manifest.json"))
    assert.equal(hash(b), manifest.files[p.slice(name.length + 1)]);
  mkdirSync(dirname(join(temp, p)), { recursive: true });
  writeFileSync(join(temp, p), b);
}
const exe = join(root, "Vekiro.exe");
const source = contents[name + "/Vekiro.exe"];
const pe = Buffer.from(source);
assert.equal(pe.subarray(0, 2).toString(), "MZ");
const start = pe.readUInt32LE(60);
assert.equal(pe.readUInt16LE(start + 4), 0x8664);
assert.equal(pe.readUInt16LE(start + 24 + 68), 2);
const win = process.env.SystemRoot;
const options = {
  cwd: temp,
  windowsHide: true,
  env: {
    PATH: join(win, "System32"),
    SystemRoot: win,
    WINDIR: win,
    TEMP: temp,
    TMP: temp,
  },
};
const call = (arg) =>
  spawnSync(exe, [arg], { ...options, timeout: 12000, encoding: "utf8" });
function checkHttp(url, path, headers = {}, method = "GET") {
  return new Promise((res, rej) => {
    const req = request(
      url,
      { path, method, headers, timeout: 8000 },
      (response) => {
        const data = [];
        response.on("data", (b) => data.push(b));
        response.on("end", () =>
          res({
            code: response.statusCode,
            headers: response.headers,
            data: Buffer.concat(data),
          }),
        );
      },
    );
    req.on("error", rej);
    req.on("timeout", () => req.destroy(new Error("Timeout")));
    req.end();
  });
}
async function exercise(busy) {
  const child = spawn(exe, ["--no-browser"], options);
  const exit = once(child, "exit");
  const url = await Promise.race([
    once(child.stdout, "data").then(([v]) => v.toString().trim()),
    exit.then(() => {
      throw Error("Launcher exited early");
    }),
    delay(15000, null, { ref: false }).then(() => {
      throw Error("Startup timeout");
    }),
  ]);
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    if (busy) assert.notEqual(new URL(url).port, "5181");
    assert.equal(call("--status").stdout.trim(), url);
    assert.equal(call("--no-browser").stdout.trim(), url);
    const home = await checkHttp(url, "/");
    assert.equal(home.code, 200);
    assert.match(
      home.headers["content-security-policy"],
      /frame-ancestors 'none'/,
    );
    assert.equal((await checkHttp(url, "/missing")).code, 404);
    assert.equal((await checkHttp(url, "/../main.go")).code, 404);
    assert.equal(
      (await checkHttp(url, "/", { Host: "example.invalid" })).code,
      403,
    );
    assert.equal(
      (await checkHttp(url, "/", { Origin: "https://example.invalid" })).code,
      403,
    );
    assert.equal((await checkHttp(url, "/", {}, "POST")).code, 405);
    if (busy) {
      console.log("Port conflict and restart passed");
      return;
    }
    for (const [path, digest] of Object.entries(manifest.embedded)) {
      const result = await checkHttp(url, "/" + path);
      assert.equal(result.code, 200, path);
      assert.equal(hash(result.data), digest, path);
      assert.equal(
        hash(readFileSync(join("dist", path))),
        digest,
        "Local production build differs: " + path,
      );
    }
    console.log(
      "Startup, single instance, local-only and embedded content passed",
    );
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(msg.text());
      });
      await page.route("**/*", (route) => {
        const address = route.request().url();
        if (address.startsWith(url) || /^(blob|data):/.test(address))
          return route.continue();
        errors.push("Nonlocal request");
        return route.abort();
      });
      await page.goto(url);
      await page.waitForFunction(
        () => window.techabj?.status().loaded && !window.techabj.status().busy,
        null,
        { timeout: 180000 },
      );
      const model = await page.evaluate(() => window.techabj.inspect());
      assert.equal(model.links.length, 42);
      await testStudio(page);
    await testAI(page,"Windows");
      assert.equal(model.joints.length, 41);
      assert.equal(model.ros2.root, "base");
      assert.equal(model.ros2.previewRoot, "workbench_root");
      assert.deepEqual(model.ros2.errors, []);
      assert.match(model.analysis.tcp, /Yaw:/);
      const workspace = model.analysis.workspace;
      assert.equal(workspace.selected, "FL_foot");
      assert.equal(model.analysis.ranges.length, 12);
      assert.equal(workspace.sampleCount, 128);
      assert.ok(workspace.comparisonPairs > 0);
      for (const leg of ["FL", "FR", "RL", "RR"]) {
        const bounds = workspace.bounds[leg + "_foot"];
        for (const key of ["X", "Y", "Z", "Roll", "Pitch", "Yaw"]) {
          assert.ok(bounds[key].every(Number.isFinite));
          assert.ok(bounds[key][1] > bounds[key][0], leg + " " + key);
        }
      }
      assert.ok(model.pose.FL_calf_joint[0] < 0);
      assert.ok(
        model.joints
          .filter((j) => j.type === "revolute")
          .every(
            (j) =>
              model.pose[j.name][0] >= j.lower &&
              model.pose[j.name][0] <= j.upper,
          ),
      );
      await page.screenshot({ path: join(temp, "workbench.png") });
      await page.locator("#ros-open").click();
      await page.screenshot({ path: join(temp, "ros.png") });
      const waitForZip = page.waitForEvent("download", { timeout: 60000 });
      await page.locator("#ros-download").click();
      const zip = await waitForZip;
      const pkg = unzipSync(readFileSync(await zip.path()));
      const prefix = "go2_description/";
      assert.equal(
        Object.keys(pkg).filter((p) => p.endsWith(".dae")).length,
        7,
      );
      assert.ok(pkg[prefix + "LICENSE"]);
      const pose = JSON.parse(strFromU8(pkg[prefix + "config/pose.json"]));
      assert.equal(Object.keys(pose).length, 12);
      assert.equal(pose.FL_calf_joint, model.pose.FL_calf_joint[0]);
      assert.match(
        strFromU8(pkg[prefix + "urdf/robot.urdf"]),
        /package:\/\/go2_description\/meshes\//,
      );
      assert.match(
        strFromU8(pkg[prefix + "launch/display.launch.py"]),
        /robot_state_publisher/,
      );
      assert.match(
        strFromU8(pkg[prefix + "launch/display.launch.py"]),
        /kdl_root/,
      );
      assert.doesNotMatch(
        strFromU8(pkg[prefix + "urdf/robot.urdf"]),
        /workbench_root/,
      );
      await zip.saveAs(join(temp, "go2_description.zip"));
      await page.locator("#ros-close").click();
      const urdf = page.waitForEvent("download");
      await page.locator("#export-urdf").click();
      assert.equal((await urdf).suggestedFilename(), "go2_description.urdf");
      for (const kind of ["exo", "rover", "rig"]) {
        await page.locator("#lab-open").click();
        await page.locator('[data-kind="' + kind + '"]').click();
        const acceptReplace = dialog => {
          assert.equal(dialog.type(),"confirm");
          assert.match(dialog.message(), /替换当前模型|Replace the model/);
          return dialog.accept();
        };
        page.on("dialog",acceptReplace);
        await page.locator("#lab-load").click();
        await page.locator(".lab-dialog").waitFor({state:"detached"});
        page.off("dialog",acceptReplace);
        assert.equal(await page.locator("#robot-label").textContent(),"lab_"+kind);
        await page.locator("#ros-open").click();
        const output = page.waitForEvent("download");
        await page.locator("#ros-download").click();
        const download = await output;
        const filename = "lab_" + kind + "_description.zip";
        assert.equal(download.suggestedFilename(), filename);
        await download.saveAs(join(temp, filename));
        await page.locator("#ros-close").click();
      }
      await page.locator("#file-picker").setInputFiles({
        name: "fixture.urdf",
        mimeType: "application/xml",
        buffer: Buffer.from(
          '<robot name="offline"><link name="base"><visual><geometry><box size="1 2 3"/></geometry></visual></link></robot>',
        ),
      });
      await page.waitForFunction(
        () =>
          window.techabj.status().loaded &&
          !window.techabj.status().busy &&
          window.techabj.inspect().robot === "offline",
      );
      const preview = await page.evaluate(() =>
        window.techabj.preview({
          version: 1,
          revision: window.techabj.status().revision,
          collision: true,
          masses: [{ name: "base", kg: 1.5 }],
        }),
      );
      assert.equal(preview.changes.length, 2);
      await page.locator("#ros-apply").click();
      await page.waitForFunction(
        () =>
          !window.techabj.status().busy &&
          window.techabj.inspect().links[0].mass === 1.5,
      );
      assert.deepEqual(errors, []);
      console.log("Offline Go2 scans, ROS 2 ZIP, URDF and JSON plan passed");
    } finally {
      await browser.close();
    }
  } finally {
    const stop = call("--stop");
    const [code] = await Promise.race([
      exit,
      delay(10000, null, { ref: false }).then(() => {
        throw Error("Shutdown timeout");
      }),
    ]);
    assert.equal(stop.status, 0);
    assert.equal(code, 0);
    assert.equal(call("--status").status, 1);
    await assert.rejects(checkHttp(url, "/"));
  }
}
await exercise(false);
const listener = createServer();
try {
  await new Promise((resolve, reject) =>
    listener
      .once("error", (e) => (e.code === "EADDRINUSE" ? resolve() : reject(e)))
      .listen(5181, "127.0.0.1", resolve),
  );
  await exercise(true);
} finally {
  if (listener.listening) listener.close();
}
assert.deepEqual(
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name))
    .sort(),
  Object.keys(contents)
    .map((p) => join(temp, p))
    .sort(),
);
console.log("Windows x64 portable OK", hash(bytes), temp.split(/[/\\]/).at(-1));
