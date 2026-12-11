#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../packages/pilot-sdk/scripts/build.mjs");
execFileSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: "inherit" });
