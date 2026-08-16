import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { wranglerSecretCommand } from "./put-app-secret.mjs";

test("uses the installed Wrangler entry point without exposing the token", async () => {
  const workerDirectory = resolve("apps/app-worker");
  const invocation = wranglerSecretCommand(workerDirectory);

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
