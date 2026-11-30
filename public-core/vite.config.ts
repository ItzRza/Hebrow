import { defineConfig } from "vite";

// The Tauri CLI reads this config. Vite serves the shell UI at http://localhost:1420
// during development; `tauri build` points `frontendDist` at `../dist`.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Never trigger a rebuild from the Rust crate.
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: "esbuild",
    sourcemap: false,
    chunkSizeWarningLimit: 900,
  },
});
