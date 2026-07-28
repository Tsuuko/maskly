import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { loadDeployEnv } from "./run-with-deploy-env.mjs";

test("root env values override inherited terminal values", async () => {
  const directory = await mkdtemp(join(tmpdir(), "maskly-deploy-env-"));
  try {
    const envFile = join(directory, ".env");
    await writeFile(
      envFile,
      "CLOUDFLARE_D1_DATABASE_ID=database-from-file\nCLOUDFLARE_R2_BUCKET_NAME=bucket-from-file\n",
    );
    const env = await loadDeployEnv(pathToFileURL(envFile), {
      CLOUDFLARE_D1_DATABASE_ID: "",
      CLOUDFLARE_R2_BUCKET_NAME: "stale-terminal-value",
    });

    assert.equal(env.CLOUDFLARE_D1_DATABASE_ID, "database-from-file");
    assert.equal(env.CLOUDFLARE_R2_BUCKET_NAME, "bucket-from-file");
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});

test("existing environment is preserved when the env file is absent", async () => {
  const env = await loadDeployEnv(pathToFileURL(join(tmpdir(), "maskly-missing-env")), {
    CLOUDFLARE_D1_DATABASE_ID: "database-from-ci",
  });

  assert.equal(env.CLOUDFLARE_D1_DATABASE_ID, "database-from-ci");
});
