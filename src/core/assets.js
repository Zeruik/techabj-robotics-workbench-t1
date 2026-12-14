/** Local-only mesh resolution. Ambiguous names must never pick an arbitrary file. */
export function normalizeAssetPath(path) {
  const value = decodeURIComponent(String(path))
    .replaceAll("\\", "/")
    .replace(/^package:\/\//, "")
    .replace(/^\.\//, "");
  if (/^(?:[a-z]+:|\/)/i.test(value) || value.split("/").includes(".."))
    throw new Error("Asset paths must be relative: " + value.split("/").at(-1));
  return value;
}

export function resolveAsset(uri, files) {
  const path = normalizeAssetPath(uri).toLowerCase();
  for (const predicate of [
    (f) => normalizeAssetPath(f.relativePath).toLowerCase() === path,
    (f) => {
      const p = normalizeAssetPath(f.relativePath).toLowerCase();
      return p.endsWith("/" + path) || path.endsWith("/" + p);
    },
    (f) =>
      normalizeAssetPath(f.relativePath).split("/").at(-1).toLowerCase() ===
      path.split("/").at(-1),
  ]) {
    const matches = files.filter(predicate);
    if (matches.length > 1)
      throw new Error("Ambiguous mesh filename: " + path.split("/").at(-1));
    if (matches.length === 1) return matches[0];
  }
  throw new Error("Missing mesh asset: " + path.split("/").at(-1));
}

export function disposeRobot(robot) {
  const geometries = new Set(),
    materials = new Set(),
    textures = new Set();
  robot?.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of [].concat(object.material || [])) {
      materials.add(material);
      for (const value of Object.values(material))
        if (value?.isTexture) textures.add(value);
    }
  });
  geometries.forEach((g) => g.dispose());
  materials.forEach((m) => m.dispose());
  textures.forEach((t) => t.dispose());
}
