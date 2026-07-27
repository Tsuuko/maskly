import { spawn } from "node:child_process";

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error("CLOUDFLARE_API_TOKEN must be set before deployment.");
const child = spawn(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  [
    "--filter",
    "@maskly/app-worker",
    "exec",
    "wrangler",
    "secret",
    "put",
    "CLOUDFLARE_API_TOKEN",
    "--config",
    ".wrangler.generated.json",
  ],
  { stdio: ["pipe", "inherit", "inherit"] },
);
child.stdin.end(`${token}\n`);
child.on("error", (error) => {
  throw error;
});
child.on("exit", (code) => process.exit(code ?? 1));
