import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import packageInfo from "./package.json";

const here = path.dirname(fileURLToPath(import.meta.url));
const brain = path.resolve(here, "packages/pilot-brain/src/index.ts");
const gui = path.resolve(here, "packages/pilot-gui/src");
const backendPort = Number(process.env.PILOT_PORT || 17421);

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageInfo.version),
    __PILOT_STANDALONE__: JSON.stringify(true),
    __PILOT_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
    alias: [
      { find: "@pilotthu/gui/tokens.css", replacement: path.resolve(gui, "tokens.css") },
      { find: "@pilotthu/gui/pilot.css", replacement: path.resolve(gui, "pilot.css") },
      { find: "@pilotthu/gui", replacement: path.resolve(gui, "index.ts") },
      { find: "@pilotthu/brain", replacement: brain },
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 17420,
    strictPort: true,
    hmr: { host: "127.0.0.1", clientPort: 17420 },
    headers: { "Cache-Control": "no-store" },
    proxy: {
      "/__pilot": {
        target: `http://127.0.0.1:${backendPort}`,
        changeOrigin: false,
      },
      "/health": {
        target: `http://127.0.0.1:${backendPort}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
