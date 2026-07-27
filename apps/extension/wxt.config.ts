import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "maskly",
    description: "Create and copy private email aliases for the current site.",
    permissions: ["activeTab", "storage", "tabs"],
    action: { default_title: "maskly" },
    version: normalizeVersion(process.env.WXT_VERSION),
  },
});

function normalizeVersion(tag: string | undefined): string {
  const match = tag?.match(/^v?(\d+)\.(\d+)\.(\d+)(?:[.-](\d+))?/);
  return match ? [match[1], match[2], match[3], match[4]].filter(Boolean).join(".") : "0.0.0";
}
