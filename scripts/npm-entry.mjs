#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
const result = spawnSync("deno", [
  "run",
  "--allow-read",
  "--allow-write",
  "--allow-run=deno,z3",
  cli,
  ...process.argv.slice(2),
], { stdio: "inherit" });

if (result.error) {
  console.error(`Portafilter requires Deno on PATH. ${result.error.message}`);
}
process.exitCode = result.status ?? 1;
