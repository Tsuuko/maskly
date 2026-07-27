import { defineConfig } from "wxt";

export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifest: {
    name: "maskly",
    description: "Create and copy private email aliases for the current site.",
    permissions: ["activeTab", "storage", "tabs"],
    action: { default_title: "maskly" },
  },
});
