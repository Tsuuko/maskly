import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME_TOKEN_SECRET = "EMAIL_ROUTING_API_TOKEN";
const LEGACY_TOKEN_SECRET = "CLOUDFLARE_API_TOKEN";

export function wranglerSecretCommand(
  action = "put",
  secretName = RUNTIME_TOKEN_SECRET,
  workerDirectory = resolve("apps/app-worker"),
) {
  return {
    command: process.execPath,
    args: [
      resolve(workerDirectory, "node_modules/wrangler/bin/wrangler.js"),
      "secret",
      action,
      ...(action === "list" ? ["--format", "json"] : [secretName]),
      "--config",
      ".wrangler.generated.json",
    ],
    cwd: workerDirectory,
  };
}

export function secretNames(value) {
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error("Wrangler returned an invalid secret list.");
  return parsed.flatMap((item) =>
    item && typeof item === "object" && typeof item.name === "string" ? [item.name] : [],
  );
}

function runWrangler(invocation, input, captureOutput = false) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      stdio: ["pipe", captureOutput ? "pipe" : "inherit", "inherit"],
    });
    let output = "";
    if (captureOutput)
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        output += chunk;
      });
    child.stdin.end(input ?? "");
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise(output);
      else reject(new Error(`Wrangler exited with code ${code ?? 1}.`));
    });
  });
}

async function main() {
  const token = process.env.CLOUDFLARE_EMAIL_ROUTING_API_TOKEN;
  if (!token) throw new Error("CLOUDFLARE_EMAIL_ROUTING_API_TOKEN must be set before deployment.");
  await runWrangler(wranglerSecretCommand(), `${token}\n`);
  const names = secretNames(await runWrangler(wranglerSecretCommand("list"), null, true));
  if (names.includes(LEGACY_TOKEN_SECRET)) {
    await runWrangler(wranglerSecretCommand("delete", LEGACY_TOKEN_SECRET), "y\n");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
