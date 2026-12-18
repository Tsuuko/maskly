/// <reference types="vitest/config" />
import { readFileSync, rmSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const { version } = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: "exclude-msw-worker-in-production",
      apply: "build",
      closeBundle() {
        if (mode === "production") {
          rmSync(new URL("./dist/mockServiceWorker.js", import.meta.url), { force: true });
        }
      },
    },
  ],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  // Keep the lazily-imported tldts chunk out of the initial preload set; it
  // only matters once a user pastes a URL into the create-alias dialog.
  build: {
    modulePreload: {
      resolveDependencies: (_filename, deps) => deps.filter((url) => !/es6-|tldts/.test(url)),
    },
  },
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:8787" },
  },
  test: {
    environment: "jsdom",
    coverage: {
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/env.d.ts"],
    },
  },
}));
