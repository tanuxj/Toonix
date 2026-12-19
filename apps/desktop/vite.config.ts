import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Tauri loads the dev server from a fixed port (see src-tauri/tauri.conf.json `devUrl`).
// 1430, not Vite's default, so Toonix can run next to other local Tauri projects.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1430, strictPort: true, host: "localhost" },
  // WebView2 on Windows is evergreen Chromium; macOS WebKit 16+ handles ES2022 too.
  build: { target: "es2022", sourcemap: true },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    environment: "jsdom",
    setupFiles: ["test/setup.ts"],
    // The first test in a file also pays for loading the whole studio; under parallel load that can
    // pass the 5 s default.
    testTimeout: 20_000,
  },
});
