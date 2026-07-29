import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { secretNames, wranglerSecretCommand } from "./put-app-secret.mjs";

test("uses the installed Wrangler entry point without exposing the token", async () => {
  const workerDirectory = resolve("apps/app-worker");
  const invocation = wranglerSecretCommand("put", "EMAIL_ROUTING_API_TOKEN", workerDirectory);

  assert.equal(invocation.command, process.execPath);
  assert.equal(invocation.cwd, workerDirectory);
  assert.deepEqual(invocation.args.slice(1), [
    "secret",
    "put",
    "EMAIL_ROUTING_API_TOKEN",
    "--config",
    ".wrangler.generated.json",
  ]);
  assert.equal(
    invocation.args.some((argument) => argument.includes("pnpm")),
    false,
  );
  await access(invocation.args[0]);
});

test("builds commands for listing and deleting the legacy runtime secret", () => {
  const workerDirectory = resolve("apps/app-worker");
  expectArgs(wranglerSecretCommand("list", undefined, workerDirectory), [
    "secret",
    "list",
    "--format",
    "json",
    "--config",
    ".wrangler.generated.json",
  ]);
  expectArgs(wranglerSecretCommand("delete", "CLOUDFLARE_API_TOKEN", workerDirectory), [
    "secret",
    "delete",
    "CLOUDFLARE_API_TOKEN",
    "--config",
    ".wrangler.generated.json",
  ]);
});

test("reads secret names from Wrangler JSON output", () => {
  assert.deepEqual(secretNames('[{"name":"EMAIL_ROUTING_API_TOKEN","type":"secret_text"}]'), [
    "EMAIL_ROUTING_API_TOKEN",
  ]);
  assert.throws(() => secretNames("{}"), /invalid secret list/);
});

function expectArgs(invocation, expected) {
  assert.deepEqual(invocation.args.slice(1), expected);
}
