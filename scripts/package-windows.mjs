import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  existsSync,
} from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hostname, userInfo } from "node:os";
import { chromium } from "@playwright/test";
import { zipSync } from "fflate";

process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
if (process.platform !== "win32" || process.arch !== "x64")
  throw Error("Build on Windows x64");
const { version } = JSON.parse(readFileSync("package.json"));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid version");
const read = (p) => readFileSync(p, "utf8");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const go = existsSync(".runtime/go/bin/go.exe")
  ? resolve(".runtime/go/bin/go.exe")
  : "go";
const goroot = execFileSync(go, ["env", "GOROOT"], { encoding: "utf8" }).trim();
const env = {
  ...process.env,
  GOOS: "windows",
  GOARCH: "amd64",
  CGO_ENABLED: "0",
  GO111MODULE: "on",
  GOWORK: "off",
  GOENV: "off",
  GOFLAGS: "-p=1",
  GOMAXPROCS: "2",
  GOMEMLIMIT: "160MiB",
  GOTOOLCHAIN: "local",
};
mkdirSync(".runtime", { recursive: true });
const work = mkdtempSync(resolve(".runtime/portable-"));
const write = (p, data) => {
  const target = join(work, p);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
};
const publicFiles = new Set([
  "Draft-LICENSE.txt",
  "brand/techabj-mark.svg",
  "brand/techabj-mark-light.svg",
  "brand/vekiro.png",
  ...[
    "LICENSE",
    "SOURCE.md",
    "go2_description.urdf",
    ...[
      "base",
      "hip",
      "thigh",
      "thigh_mirror",
      "calf",
      "calf_mirror",
      "foot",
    ].map((x) => "dae/" + x + ".dae"),
  ].map((x) => "robots/unitree-go2/" + x),
]);
const html = read("dist/index.html");
const inline = html
  .match(/<script>([\s\S]*?)<\/script>/)[1]
  .replaceAll("\r\n", "\n");
const inlineHash = createHash("sha256").update(inline).digest("base64");
const embedded = {};
for (const file of readdirSync("dist", {
  recursive: true,
  withFileTypes: true,
})) {
  if (file.isDirectory()) continue;
  const name = join(file.parentPath, file.name).replaceAll("\\", "/");
  const rel = name.slice(5);
  if (
    !file.isFile() ||
    !(
      rel === "index.html" ||
      publicFiles.delete(rel) ||
      /^assets\/(?:vendor-[\w-]+|index|rolldown-runtime|workspace\.worker|recording\.worker)-[\w-]+\.(?:js|css)$/.test(rel)
    )
  )
    throw Error("Unexpected asset " + name);
  const data = readFileSync(name);
  if (
    !rel.startsWith("assets/") &&
    rel !== "index.html" &&
    !data.equals(readFileSync(join("public", rel)))
  )
    throw Error("Stale asset " + name);
  write(name, data);
  embedded[rel] = hash(data);
}
if (publicFiles.size) throw Error("Missing public files");
write("main.go", readFileSync("scripts/windows/main.go"));
write("studio.go", readFileSync("scripts/windows/studio.go"));
write("ai.go", readFileSync("scripts/windows/ai.go"));
// A stable module name keeps the host directory out of Go build metadata.
const modulePath = "techabj.local/workbench/portable";
write("go.mod", "module " + modulePath + "\n\ngo 1.27.0\n");

// Convert the project's own SVG into a multi-resolution Win32 icon.
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const sizes = [16, 32, 48, 64, 128, 256];
  const dir = Buffer.alloc(6 + 16 * sizes.length);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(sizes.length, 4);
  const images = [];
  let offset = dir.length;
  for (const [i, size] of sizes.entries()) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      "<style>body{margin:0}svg{display:block;width:100%}</style>" +
        read("public/brand/techabj-mark.svg"),
    );
    const image = await page.screenshot({ omitBackground: true });
    const start = 6 + i * 16;
    dir[start] = dir[start + 1] = size % 256;
    dir.writeUInt16LE(1, start + 4);
    dir.writeUInt16LE(32, start + 6);
    dir.writeUInt32LE(image.length, start + 8);
    dir.writeUInt32LE(offset, start + 12);
    images.push(image);
    offset += image.length;
  }
  write("brand.ico", Buffer.concat([dir, ...images]));
} finally {
  await browser.close();
}
const numbers = version.replaceAll(".", ",") + ",0";
write(
  "app.rc",
  [
    '1 ICON "brand.ico"',
    "1 VERSIONINFO",
    "FILEVERSION " + numbers,
    "PRODUCTVERSION " + numbers,
    "FILEOS 0x40004",
    "FILETYPE 1",
    "BEGIN",
    'BLOCK "StringFileInfo"',
    "BEGIN",
    'BLOCK "040904b0"',
    "BEGIN",
    'VALUE "CompanyName", "TechABJ"',
    'VALUE "ProductName", "Vekiro Robotics Workbench"',
    'VALUE "FileDescription", "Vekiro Robotics Workbench Portable"',
    'VALUE "FileVersion", "' + version + '"',
    'VALUE "ProductVersion", "' + version + '"',
    'VALUE "LegalCopyright", "Copyright (c) 2026 TechABJ"',
    "END",
    "END",
    'BLOCK "VarFileInfo"',
    "BEGIN",
    'VALUE "Translation", 0x409, 1200',
    "END",
    "END",
    "",
  ].join("\n"),
);
const run = (file, args) =>
  execFileSync(file, args, { cwd: work, env, stdio: "inherit" });
run("windres", [
  "-i",
  "app.rc",
  "-O",
  "coff",
  "-o",
  "resource_windows_amd64.syso",
]);
const binary = "Vekiro.exe";
run(go, [
  "build",
  "-trimpath",
  "-buildvcs=false",
  "-ldflags",
  "-s -w -H=windowsgui -buildid= -X main.version=" +
    version +
    " -X main.inlineHash=" +
    inlineHash,
  "-o",
  binary,
  ".",
]);
const name = "Vekiro-v" + version + "-windows-x64";
const exe = readFileSync(join(work, binary));
const metadata = execFileSync(go, ["version", "-m", binary], {
  cwd: work,
  env,
  encoding: "utf8",
}).replaceAll("\r", "");
if (
  !metadata.includes("\tpath\t" + modulePath + "\n") ||
  !metadata.includes("\tmod\t" + modulePath + "\t(devel)") ||
  /(?:_[/\\][a-z]_[/\\]|[a-z]:[/\\]|\.runtime[/\\]|\.git[/\\])/i.test(metadata)
)
  throw Error("Unexpected path or module in executable metadata");
const entries = {
  [binary]: exe,
  "START-HERE.txt": Buffer.from(
    "\ufeff" + read("docs/portable.txt").replace(/\r?\n/g, "\r\n"),
  ),
  "LICENSE.txt": readFileSync("LICENSE"),
  "licenses/Studio.txt": Buffer.from(["node_modules/react/LICENSE", "node_modules/react-dom/LICENSE", "node_modules/scheduler/LICENSE", "node_modules/@mcap/core/LICENSE", "node_modules/@foxglove/cdr/LICENSE", "node_modules/@foxglove/crc/LICENSE.md", "node_modules/tslib/LICENSE.txt", "node_modules/heap-js/LICENSE", "node_modules/fzstd/LICENSE"].map(name=>name+"\n"+read(name)).join("\n\n")),
  "licenses/Draft.txt": readFileSync("public/Draft-LICENSE.txt"),
  "licenses/Go.txt": readFileSync(join(goroot, "LICENSE")),
  "licenses/Go-patents.txt": readFileSync(join(goroot, "PATENTS")),
  "licenses/Unitree-Go2.txt": readFileSync("public/robots/unitree-go2/LICENSE"),
  "licenses/Unitree-source.md": readFileSync(
    "public/robots/unitree-go2/SOURCE.md",
  ),
  "licenses/urdf-loader.txt": readFileSync("docs/licenses/urdf-loader.txt"),
  "licenses/urdf-loader-notice.txt": Buffer.from(
    read("node_modules/urdf-loader/README.md").split("# LICENSE").at(-1).trim(),
  ),
  ...Object.fromEntries(
    ["three", "three-mesh-bvh", "fflate"].map((pkg) => [
      "licenses/" + pkg + ".txt",
      readFileSync("node_modules/" + pkg + "/LICENSE"),
    ]),
  ),
};
for (const [file, bytes] of Object.entries(entries)) {
  const secrets = [
    process.cwd(),
    process.cwd().replaceAll("\\", "/"),
    process.cwd().replaceAll("\\", "/").replace(":", "_"),
    work.split("\\").at(-1),
    hostname(),
    userInfo().username,
    process.env.USERPROFILE,
    goroot,
  ].filter(
    (s) =>
      s?.length >= 3 &&
      !["runneradmin", "runner", "user", "admin", "administrator"].includes(
        s.toLowerCase(),
      ),
  );
  const lower = bytes.toString("latin1").toLowerCase();
  for (const s of secrets) {
    for (const enc of ["utf8", "utf16le"]) {
      if (bytes.includes(Buffer.from(s, enc)) && s.length > 5)
        throw Error("Local identifier in " + file);
    }
    if (
      new RegExp(
        "(^|[^a-z0-9_])" +
          s.toLowerCase().replace(/[.*+?^$()|[\]\\{}]/g, "\\$&") +
          "([^a-z0-9_]|$)",
      ).test(lower)
    )
      throw Error("Local identifier in " + file);
  }
  if (
    /(?:[a-z]:[\\/]users[\\/]|gh[pousr]_[a-z\d]{30,}|github_pat_[\w]{40,}|-----begin (?:rsa |ec )?private key-----)/i.test(
      lower,
    )
  )
    throw Error("Check private content in " + file);
}
entries["manifest.json"] = Buffer.from(
  JSON.stringify(
    {
      name,
      version,
      files: Object.fromEntries(
        Object.entries(entries).map(([k, v]) => [k, hash(v)]),
      ),
      embedded,
    },
    null,
    2,
  ) + "\n",
);
const archive = zipSync(
  Object.fromEntries(
    Object.entries(entries).map(([k, v]) => [name + "/" + k, v]),
  ),
  { level: 6, mtime: new Date(2026, 0, 1) },
);
mkdirSync(".release/windows", { recursive: true });
writeFileSync(".release/windows/" + name + ".zip", archive);
writeFileSync(
  ".release/windows/SHA256SUMS.txt",
  hash(archive) + "  " + name + ".zip\n",
);
console.log(name + ".zip", archive.length, "bytes", hash(archive));
