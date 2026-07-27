import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  publicDir: mode === "production" ? false : "public",
  server: {
    port: 5173,
    proxy: { "/api": "http://localhost:8787" },
  },
}));
