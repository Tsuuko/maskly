import { readFileSync } from "node:fs";
import { defineConfig } from "wxt";

const { version: packageVersion } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "maskly",
    description: "Create and copy private email aliases for the current site.",
    permissions: ["activeTab", "storage", "tabs"],
    optional_host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
    action: { default_title: "maskly" },
    version: normalizeVersion(process.env.WXT_VERSION ?? packageVersion),
  },
});

function normalizeVersion(tag: string | undefined): string {
  const match = tag?.match(/^(?:extension-)?v?(\d+)\.(\d+)\.(\d+)(?:[.-](\d+))?/);
  return match ? [match[1], match[2], match[3], match[4]].filter(Boolean).join(".") : "0.0.0";
}
