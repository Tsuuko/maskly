/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  publicDir: mode === "production" ? false : "public",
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
  },
}));
