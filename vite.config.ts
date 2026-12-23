import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [vue()],
  // Keep Rust's messages visible in `npm run dev`.
  clearScreen: false,
  server: {
    // Must match devUrl in src-tauri/tauri.conf.json.
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  build: {
    // The content security policy blocks data: addresses, so keep small files as files.
    assetsInlineLimit: 0,
  },
  test: {
    include: ["{src,tests}/**/*.test.ts"],
    environment: "happy-dom",
    // Some tests check styles.
    css: true,
  },
});
