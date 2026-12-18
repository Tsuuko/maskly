import { readdir, readFile } from "node:fs/promises";

const MAX_POPUP_BYTES = 256 * 1024;
const outDir = new URL("../apps/extension/.output/chrome-mv3/", import.meta.url);

const chunks = await readdir(new URL("./chunks/", outDir));
const popupChunk = chunks.find((name) => name.startsWith("popup-") && name.endsWith(".js"));
if (!popupChunk) throw new Error("Extension popup chunk not found; run the build first.");

const bundle = await readFile(new URL(`./chunks/${popupChunk}`, outDir), "utf8");
const bundleBytes = Buffer.byteLength(bundle);

if (bundleBytes > MAX_POPUP_BYTES) {
  throw new Error(
    `Extension popup is ${bundleBytes} bytes; expected at most ${MAX_POPUP_BYTES}. Check for heavy transitive dependencies.`,
  );
}

for (const signature of ["allowIcannDomains", "extractHostname", "siteKeyFromUrlSync"]) {
  if (bundle.includes(signature)) {
    throw new Error(
      `Extension popup unexpectedly contains heavy dependency signature: ${signature}`,
    );
  }
}

console.log(`Extension popup bundle check passed (${bundleBytes} bytes).`);
