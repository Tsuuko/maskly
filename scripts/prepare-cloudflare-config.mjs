import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, printParseErrorCode } from "jsonc-parser";

export function parseWranglerConfig(text, sourcePath = "wrangler.jsonc") {
  const errors = [];
  const config = parse(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !config || typeof config !== "object") {
    const details = errors
      .map(({ error, offset }) => `${printParseErrorCode(error)} at offset ${offset}`)
      .join(", ");
    throw new Error(`Invalid JSONC in ${sourcePath}${details ? `: ${details}` : "."}`);
  }
  return config;
}

async function main() {
  const target = process.argv[2];
  if (target !== "app" && target !== "email")
    throw new Error("Usage: node scripts/prepare-cloudflare-config.mjs <app|email>");
  const required = ["CLOUDFLARE_D1_DATABASE_ID", "CLOUDFLARE_R2_BUCKET_NAME"];
  if (target === "app") required.push("CLOUDFLARE_ACCOUNT_ID", "CHROME_EXTENSION_ORIGIN");
  for (const name of required)
    if (!process.env[name]) throw new Error(`${name} must be set before deployment.`);
  const directory = resolve("apps", target === "app" ? "app-worker" : "email-worker");
  const configPath = resolve(directory, "wrangler.jsonc");
  const config = parseWranglerConfig(await readFile(configPath, "utf8"), configPath);
  config.d1_databases[0].database_id = process.env.CLOUDFLARE_D1_DATABASE_ID;
  config.r2_buckets[0].bucket_name = process.env.CLOUDFLARE_R2_BUCKET_NAME;
  if (target === "app") {
    config.vars.CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
    config.vars.CHROME_EXTENSION_ORIGIN = process.env.CHROME_EXTENSION_ORIGIN;
  }
  await writeFile(
    resolve(directory, ".wrangler.generated.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
