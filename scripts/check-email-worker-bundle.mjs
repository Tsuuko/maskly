import { readFile } from "node:fs/promises";

const MAX_BUNDLE_BYTES = 32 * 1024;
const bundleUrl = new URL("../apps/email-worker/dist/index.js", import.meta.url);
const bundle = await readFile(bundleUrl, "utf8");
const bundleBytes = Buffer.byteLength(bundle);

if (bundleBytes > MAX_BUNDLE_BYTES) {
  throw new Error(
    `Email Worker bundle is ${bundleBytes} bytes; expected at most ${MAX_BUNDLE_BYTES} bytes. Check for heavy transitive dependencies.`,
  );
}

for (const signature of ["PostalMime", "MimeNode", "maxNestingDepth", "siteKeyFromUrl"]) {
  if (bundle.includes(signature)) {
    throw new Error(
      `Email Worker bundle unexpectedly contains heavy dependency signature: ${signature}`,
    );
  }
}

console.log(`Email Worker bundle check passed (${bundleBytes} bytes).`);
