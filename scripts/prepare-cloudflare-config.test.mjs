import assert from "node:assert/strict";
import test from "node:test";
import { parseWranglerConfig } from "./prepare-cloudflare-config.mjs";

test("parses valid JSONC with comments and trailing commas", () => {
  const parsed = parseWranglerConfig(`{
    // comment
    "name": "maskly-email",
    "observability": { "enabled": true, },
  }`);
  assert.deepEqual(parsed, { name: "maskly-email", observability: { enabled: true } });
});

test("rejects malformed JSONC instead of returning a partial config", () => {
  assert.throws(
    () =>
      parseWranglerConfig(
        `{ "name": "maskly-email", "observability": { "enabled": tru } }`,
        "apps/email-worker/wrangler.jsonc",
      ),
    /Invalid JSONC in apps\/email-worker\/wrangler\.jsonc/,
  );
});
