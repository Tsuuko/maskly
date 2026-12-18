import { defineConfig } from "vitest/config";
import { WxtVitest } from "wxt/testing/vitest-plugin";

export default defineConfig({
  // wxt 0.21 ships vite 7 plugin types while vitest resolves vite 8; the
  // mismatch is type-only, so erase it here.
  plugins: (await WxtVitest()) as unknown as never,
  test: {
    coverage: {
      include: ["entrypoints/**/*.{ts,tsx}", "utils/**/*.ts"],
    },
  },
});
