import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import { normalizeAssetPath } from "./assets.js";

const LIMIT = 200 * 1024 * 1024;
export async function packProject(snapshot, files) {
  const entries = {};
  let total = 0;
  const assets = [];
  for (const file of files) {
    const path = normalizeAssetPath(file.relativePath);
    if (assets.includes(path)) throw new Error("Duplicate asset path: " + path);
    const response = file.file ? null : await fetch(file.url);
    if (response && !response.ok) throw new Error("Cannot read asset: " + path);
    const bytes = new Uint8Array(await (file.file || response).arrayBuffer());
    total += bytes.length;
    if (total > LIMIT) throw new Error("Project assets exceed 200 MB");
    entries["assets/" + path] = bytes;
    assets.push(path);
  }
  entries["project.json"] = strToU8(
    JSON.stringify({
      format: "techabj-workbench",
      version: 1,
      snapshot,
      assets,
    }),
  );
  return zipSync(entries, { level: 1 });
}

export function unpackProject(bytes) {
  if (bytes.byteLength > LIMIT) throw new Error("Project exceeds 200 MB");
  let total = 0;
  const entries = unzipSync(bytes, {
    filter(entry) {
      normalizeAssetPath(entry.name);
      total += entry.originalSize;
      if (total > LIMIT) throw new Error("Expanded project exceeds 200 MB");
      return true;
    },
  });
  const data = JSON.parse(
    strFromU8(entries["project.json"] || new Uint8Array()),
  );
  if (
    data.format !== "techabj-workbench" ||
    data.version !== 1 ||
    typeof data.snapshot?.xml !== "string" ||
    !Array.isArray(data.assets)
  )
    throw new Error("Unsupported project format");
  const files = data.assets.map((path) => {
    path = normalizeAssetPath(path);
    const content = entries["assets/" + path];
    if (!content) throw new Error("Project asset missing: " + path);
    const file = new Blob([content]);
    return { relativePath: path, file, url: URL.createObjectURL(file) };
  });
  return { snapshot: data.snapshot, files };
}
