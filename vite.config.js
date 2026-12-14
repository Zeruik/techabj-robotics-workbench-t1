import { defineConfig } from "vite";

export default defineConfig({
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
