import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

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
  server: { host: "127.0.0.1", strictPort: true },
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
            { name: "vendor-project", test: /node_modules[\\/]fflate/ },
          ],
        },
      },
    },
  },
});
