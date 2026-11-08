import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    outDir: "dist",
    // Increase chunk size warning limit
    chunkSizeWarningLimit: 1000,
  },
  server: {
    port: 5173,
    strictPort: true,
    // Tauri's build output is large and, on Windows, its DLLs are locked by
    // the running dev binary — watching it kills Vite with EBUSY. Rust changes
    // are watched by the Tauri CLI, not by Vite, so there is nothing to lose.
    watch: {
      ignored: ["**/tauri/target/**"],
    },
  },
  // Prevent vite from obscuring Rust errors
  clearScreen: false,
  // Tauri expects a fixed port, fail if that port is not available
  envPrefix: ["VITE_", "TAURI_"],
});
