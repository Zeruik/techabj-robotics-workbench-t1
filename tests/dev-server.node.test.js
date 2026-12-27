import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { isFileLoadingAllowed, normalizePath, resolveConfig } from "vite";

test("development serves the live app without scanning or exposing local outputs", async () => {
  const config = await resolveConfig({ logLevel: "silent" }, "serve");
  assert.equal(config.server.host, "127.0.0.1");
  assert.deepEqual(config.optimizeDeps.entries, ["index.html"]);
  const path = (name) => normalizePath(resolve(config.root, name));
  for (const file of [
    "src/main.js",
    "index.html",
    "package.json",
    "public/brand/vekiro.png",
    "node_modules/.vite/deps/three.js",
  ]) {
    assert.equal(isFileLoadingAllowed(config, path(file)), true, file);
  }
  for (const file of [
    ".runtime/server.log",
    ".release/old/index.html",
    ".urdf-workbench.json",
    ".urdf-workbench.tmp",
    "test-results/results.json",
    "playwright-report/index.html",
    "validation-fixtures/test.urdf",
    "src/.env",
    "src/.git/config",
    "src/local.key",
  ]) {
    assert.equal(isFileLoadingAllowed(config, path(file)), false, file);
  }
  for (const directory of [".runtime", ".release"]) {
    assert.ok(config.server.watch.ignored.includes(path(directory) + "/**"));
  }
});
