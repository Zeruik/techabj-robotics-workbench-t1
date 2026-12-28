/** Build an explicit, inspectable release candidate without local runtime data. */
import { createHash } from "node:crypto";
import { readFile, readdir, lstat, mkdir, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";
import { hostname } from "node:os";
import { crc32, inflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootFiles = new Set([
  ".gitignore",
  ".gitattributes",
  "package.json",
  "package-lock.json",
  "index.html",
  "run.py",
  "README.md",
  "CHANGELOG.md",
  "LICENSE",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "playwright.config.js",
  "vite.config.js",
  "tsconfig.json",
  "启动.bat",
  "关闭.bat",
]);
const directories = new Set([
  "src",
  "public",
  "tests",
  "scripts",
  "docs",
  ".github",
]);
const forbidden = new Set([
  "node_modules",
  "dist",
  ".git",
  "__pycache__",
  ".runtime",
  ".release",
  "test-results",
  "playwright-report",
  "validation-fixtures",
  "coverage",
]);
const binaryExtensions = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".ico",
  ".glb",
  ".stl",
  ".woff",
  ".woff2",
]);
const allowedExtensions = new Set([
  ".go",
  ".rs",
  ".ts",
  ".tsx",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".html",
  ".css",
  ".md",
  ".txt",
  ".py",
  ".bat",
  ".yml",
  ".yaml",
  ".xml",
  ".urdf",
  ".dae",
  ".obj",
  ".mtl",
  ".svg",
  ...binaryExtensions,
]);
const args = process.argv.slice(2);
if (args.some((argument) => argument !== "--stage")) {
  console.error("Usage: node scripts/release-audit.mjs [--stage]");
  process.exit(2);
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const portable = (path) => path.split(sep).join("/");
const entries = [];
const problems = [];
const identityValues = [
  process.env.USERNAME,
  process.env.USER,
  hostname(),
].filter(
  (value) =>
    value &&
    value.length >= 3 &&
    !["runner", "root", "user", "admin", "administrator"].includes(
      value.toLowerCase(),
    ),
);
const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const identityPatterns = identityValues.map(
  (value) => new RegExp(`(^|[^\\w])${escaped(value)}([^\\w]|$)`, "i"),
);
const signatures = [
  ["absolute Windows path", /(?:^|[\s"'=>(])[a-z]:[\\/][^\s"'<>]+/im],
  [
    "personal home path",
    /(?:[\\/]Users[\\/]|[\\/]home[\\/])[a-z0-9_.-]+[\\/]/i,
  ],
  ["private key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  [
    "GitHub credential",
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  ],
  ["API credential", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/],
  ["AWS credential", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["credential in URL", /https?:\/\/[^\s/:]+:[^\s/@]+@/],
];

// Accept pixel-only PNG images. Reject metadata (including compressed
// text), malformed images and appended bytes. IDAT is a zlib pixel stream,
// not text: a drive-letter pattern can occur in the compressed pixels.
function verifyScreenshot(bytes) {
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return false;
  let width = 0,
    height = 0,
    channels = 0;
  const chunks = [];
  for (let i = 8; i + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(i);
    const tag = bytes.toString("latin1", i + 4, i + 8);
    const end = i + 8 + size;
    if (
      end + 4 > bytes.length ||
      crc32(bytes.subarray(i + 4, end)) !== bytes.readUInt32BE(end)
    )
      return false;
    if (tag === "IHDR" && i === 8 && size === 13) {
      width = bytes.readUInt32BE(i + 8);
      height = bytes.readUInt32BE(i + 12);
      channels = bytes[i + 17] === 2 ? 3 : bytes[i + 17] === 6 ? 4 : 0;
      if (
        !width ||
        !height ||
        !channels ||
        bytes[i + 16] !== 8 ||
        bytes[i + 18] ||
        bytes[i + 19] ||
        bytes[i + 20] ||
        width * height > 16000000
      )
        return false;
    } else if (tag === "IDAT" && channels)
      chunks.push(bytes.subarray(i + 8, end));
    else if (
      tag === "IEND" &&
      !size &&
      end + 4 === bytes.length &&
      chunks.length
    ) {
      const input = Buffer.concat(chunks);
      const expected = (width * channels + 1) * height;
      try {
        const { buffer, engine } = inflateSync(input, {
          info: true,
          maxOutputLength: expected,
        });
        return (
          buffer.length === expected && engine.bytesWritten === input.length
        );
      } catch {
        return false;
      }
    } else return false;
    i = end + 4;
  }
  return false;
}

async function inspect(path) {
  const name = basename(path);
  const rel = portable(relative(root, path));
  const stat = await lstat(path);
  if (stat.isSymbolicLink()) {
    problems.push(
      `${rel}: symbolic links are excluded from release candidates`,
    );
    return;
  }
  if (
    forbidden.has(name) ||
    name.startsWith(".env") ||
    /\.(?:log|pyc|pem|key|tgz|zip)$/i.test(name)
  ) {
    // Ignored local output is never copied, including caches under tests/scripts.
    return;
  }
  if (stat.isDirectory()) {
    for (const child of (await readdir(path)).sort())
      await inspect(join(path, child));
    return;
  }
  if (!stat.isFile()) {
    problems.push(`${rel}: unsupported filesystem entry`);
    return;
  }
  if (
    !rootFiles.has(rel) &&
    !allowedExtensions.has(extname(name).toLowerCase()) &&
    name !== "LICENSE"
  ) {
    problems.push(`${rel}: file type is outside the release allowlist`);
    return;
  }
  if (stat.size > 100 * 1024 * 1024) {
    problems.push(`${rel}: exceeds the 100 MB per-file publication limit`);
    return;
  }
  const bytes = await readFile(path);
  const screenshot = extname(name).toLowerCase() === ".png";
  if (screenshot && !verifyScreenshot(bytes))
    problems.push(rel + ": invalid screenshot or unexpected PNG metadata");
  const text = screenshot
    ? rel
    : bytes.toString(
        binaryExtensions.has(extname(name).toLowerCase()) ? "latin1" : "utf8",
      );
  for (const [category, pattern] of signatures) {
    if (pattern.test(text)) problems.push(`${rel}: ${category}`);
  }
  if (identityPatterns.some((pattern) => pattern.test(text)))
    problems.push(`${rel}: local user or machine identifier`);
  entries.push({ path: rel, size: bytes.length, sha256: sha256(bytes), bytes });
}

for (const name of (await readdir(root)).sort()) {
  if (rootFiles.has(name) || directories.has(name))
    await inspect(join(root, name));
}
for (const required of [
  "package.json",
  "package-lock.json",
  "index.html",
  "run.py",
  "README.md",
  "LICENSE",
]) {
  if (!entries.some((entry) => entry.path === required))
    problems.push(`${required}: required release file is missing`);
}
if (problems.length) {
  console.error(
    `Release audit failed (${problems.length} findings):\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
  );
  console.error(
    "Nothing was staged. Findings show categories, never secret values.",
  );
  process.exit(1);
}
const manifest = {
  product: "Vekiro Robotics Workbench",
  format: 1,
  files: entries.map(({ bytes, ...entry }) => entry),
};
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
console.log(
  `Release audit passed: ${entries.length} allowlisted files; ${entries.reduce((sum, file) => sum + file.size, 0)} bytes.`,
);
console.log(
  "Runtime state, logs, reports, fixtures outside tests, dependencies and nested Git data are excluded.",
);
if (args.includes("--stage")) {
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const destination = join(root, ".release", `vekiro-${stamp}`);
  await mkdir(destination, { recursive: true });
  for (const entry of entries) {
    const target = join(destination, entry.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entry.bytes, { flag: "wx" });
    if (sha256(await readFile(target)) !== entry.sha256)
      throw new Error(`Copy verification failed: ${entry.path}`);
  }
  await writeFile(join(destination, "RELEASE-MANIFEST.json"), manifestText, {
    flag: "wx",
  });
  console.log(`Verified candidate: ${portable(relative(root, destination))}`);
  console.log(`Manifest SHA-256: ${sha256(manifestText)}`);
} else {
  console.log(
    "Use --stage to copy these exact audited bytes into an isolated release candidate.",
  );
}
console.log(
  "This content audit is a publication check, not a substitute for tests or a manual license review.",
);
