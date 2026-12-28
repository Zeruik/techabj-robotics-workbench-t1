import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath } from "vite";

const project = normalizePath(fileURLToPath(new URL(".", import.meta.url)));
const generated = [
  ".runtime",
  ".release",
  "playwright-report",
  "validation-fixtures",
  "coverage",
  "dist",
].map((folder) => project + folder + "/**");

// An existing Go2 project may be opened from a blank tab after the local
// launcher has closed. Ship its original notices in the application module.
const notice = (file) =>
  readFileSync(
    new URL("./public/robots/unitree-go2/" + file, import.meta.url),
    "utf8",
  );

export default defineConfig({
  define: {
    __GO2_NOTICES__: JSON.stringify({
      license: notice("LICENSE"),
      source: notice("SOURCE.md"),
    }),
  },
  // Staged releases contain copies of index.html, sometimes entire worktrees.
  // Only scan the live app. Keep Vite's default deny list and serve a narrow
  // set of project files, excluding logs, launcher state and local exports.
  // Discover worker-only imports before the first scan or recording.
  optimizeDeps: {
    entries: ["index.html", "src/core/workspace.worker.js", "src/studio/recording.worker.ts"],
    include: ["urdf-loader/src/URDFClasses.js", "@foxglove/cdr", "@mcap/core", "fzstd"],
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    watch: { ignored: generated },
    fs: {
      strict: true,
      allow: ["index.html", "src", "public", "package.json", "node_modules/.vite"],
    },
  },
  preview: { host: "127.0.0.1", strictPort: true },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-three-core",
              test: /three[\\/]build[\\/]three\.core/,
            },
            {
              name: "vendor-three-renderer",
              test: /three[\\/]build[\\/]three\.module/,
            },
            { name: "vendor-three-addons", test: /three[\\/]examples/ },
            {
              name: "vendor-collision",
              test: /node_modules[\\/]three-mesh-bvh/,
            },
            { name: "vendor-urdf", test: /node_modules[\\/]urdf-loader/ },
            { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: "vendor-project", test: /node_modules[\\/]fflate/ },
          ],
        },
      },
    },
  },
});
