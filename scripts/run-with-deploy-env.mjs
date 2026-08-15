import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";

// Loads the repo root .env when present and runs the given root script.
// ponytail: kept because `node --env-file --run` does not propagate loaded
// values to the spawned script; revisit if Node fixes that.
const script = process.argv[2];
if (!script) throw new Error("Usage: node scripts/run-with-deploy-env.mjs <script>");

const env = { ...process.env };
try {
  Object.assign(env, parseEnv(await readFile(new URL("../.env", import.meta.url), "utf8")));
} catch (error) {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
}

const child = spawn(process.execPath, [`--run=${script}`], { env, stdio: "inherit" });
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
