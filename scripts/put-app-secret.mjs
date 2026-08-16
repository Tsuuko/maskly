import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RUNTIME_TOKEN_SECRET = "EMAIL_ROUTING_API_TOKEN";

export function wranglerSecretCommand(workerDirectory = resolve("apps/app-worker")) {
  return {
    command: process.execPath,
    args: [
      resolve(workerDirectory, "node_modules/wrangler/bin/wrangler.js"),
      "secret",
      "put",
      RUNTIME_TOKEN_SECRET,
      "--config",
      ".wrangler.generated.json",
    ],
    cwd: workerDirectory,
  };
}

function runWrangler(invocation, input) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd: invocation.cwd,
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.stdin.end(input ?? "");
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`Wrangler exited with code ${code ?? 1}.`));
    });
  });
}

async function main() {
  const token = process.env.CLOUDFLARE_EMAIL_ROUTING_API_TOKEN;
  if (!token) throw new Error("CLOUDFLARE_EMAIL_ROUTING_API_TOKEN must be set before deployment.");
  await runWrangler(wranglerSecretCommand(), `${token}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
