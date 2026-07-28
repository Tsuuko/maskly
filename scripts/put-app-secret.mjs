import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function wranglerSecretCommand(workerDirectory = resolve("apps/app-worker")) {
  return {
    command: process.execPath,
    args: [
      resolve(workerDirectory, "node_modules/wrangler/bin/wrangler.js"),
      "secret",
      "put",
      "CLOUDFLARE_API_TOKEN",
      "--config",
      ".wrangler.generated.json",
    ],
    cwd: workerDirectory,
  };
}

function main() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error("CLOUDFLARE_API_TOKEN must be set before deployment.");
  const { command, args, cwd } = wranglerSecretCommand();
  const child = spawn(command, args, {
    cwd,
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.stdin.end(`${token}\n`);
  child.on("error", (error) => {
    throw error;
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) main();
