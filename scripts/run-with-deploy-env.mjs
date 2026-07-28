import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const allowedScripts = new Set([
  "deploy:app:env",
  "deploy:db:env",
  "deploy:email:env",
  "deploy:secret:env",
]);
const defaultEnvFile = new URL("../.env", import.meta.url);

export async function loadDeployEnv(envFile = defaultEnvFile, baseEnv = process.env) {
  const env = { ...baseEnv };
  try {
    Object.assign(env, parseEnv(await readFile(envFile, "utf8")));
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  return env;
}

async function main() {
  const script = process.argv[2];
  if (!script || !allowedScripts.has(script)) {
    throw new Error("Unknown deployment script.");
  }
  const child = spawn(process.execPath, [`--run=${script}`], {
    env: await loadDeployEnv(),
    stdio: "inherit",
  });
  child.on("error", (error) => {
    throw error;
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
