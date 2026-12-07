import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import pkg from "./package.json" with { type: "json" };

// Core server that `npm run dev:web` starts; the dev server proxies API calls to it.
const coreTarget = `http://127.0.0.1:${process.env.MOSIM_PORT ?? "7420"}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  server: {
    host: "127.0.0.1",
    // Not 5173: that is Vite's default, so games use it, and Play would load Mosim instead of the game.
    port: 7421,
    strictPort: true,
    proxy: {
      "/health": coreTarget,
      "/ws": { target: coreTarget, ws: true },
      "/link": { target: coreTarget, ws: true },
      "/f": coreTarget,
      "/ft": coreTarget,
      "/rpc": coreTarget,
      "/demo": coreTarget,
    },
  },
  build: {
    rollupOptions: {
      // Mosim's own stage (scenes, actors and screens drawn without the game's server).
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        stage: fileURLToPath(new URL("./stage.html", import.meta.url)),
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
