import { defineConfig } from "vite";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
  build: { chunkSizeWarningLimit: 700 },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
