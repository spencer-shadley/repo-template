#!/usr/bin/env node
// @generated from jscpd.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const jscpdEntrypoint = require.resolve("jscpd/run-jscpd.js");
const policyPath = fileURLToPath(new URL("./jscpd.json", import.meta.url));
const result = spawnSync(process.execPath, [jscpdEntrypoint, "--config", policyPath], {
    cwd: process.cwd(),
    encoding: "utf8",
});
process.stdout.write(`${result.stdout || ""}${result.stderr || ""}`);
if (result.error)
    throw result.error;
if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
}
