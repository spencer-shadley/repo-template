// @generated from repo-quality-fresh/cli.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
// Runs a repo-quality-backed request through the shared `fleet-cli pkg ensure-fresh` verb
// (cli-wrappers#1549, programme cli-wrappers#1405), which keeps @spencer-shadley/repo-quality on the
// repo-template default tip with a 30-minute marker and runs the request exactly once. The freshness
// logic lives only in cli-wrappers; a host without fleet-cli still runs the request, unrefreshed.
// Usage: node ./node_modules/@spencer-shadley/repo-quality/repo-quality-fresh.mjs -- <command> [args...]
import { spawnSync } from "node:child_process";
const separator = process.argv.indexOf("--");
const request = separator === -1 ? process.argv.slice(2) : process.argv.slice(separator + 1);
const [command, ...args] = request;
if (command === undefined)
    throw new Error("usage: repo-quality-fresh.mjs -- <command> [args...]");
const options = {
    stdio: "inherit",
    shell: process.platform === "win32",
    windowsHide: true,
};
const verb = [
    "pkg",
    "ensure-fresh",
    "--package",
    "@spencer-shadley/repo-quality",
    "--source",
    "spencer-shadley/repo-template",
    "--",
    ...request,
];
let result = spawnSync(process.env["FLEET_CLI"] ?? "fleet-cli", verb, options);
// ENOENT (POSIX) or 9009 (cmd.exe "not recognized") means fleet-cli is absent: run the request as-is.
if (result.error || result.status === 9009) {
    console.error("[repo-quality-fresh] fleet-cli unavailable; running without the freshness check");
    result = spawnSync(command, args, options);
}
process.exitCode = result.status ?? 1;
