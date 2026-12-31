#!/usr/bin/env node
// @generated from knip.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
function readJsonObject(filePath) {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    if (!isRecord(parsed)) {
        throw new TypeError(`${filePath} must contain a JSON object`);
    }
    return parsed;
}
const require = createRequire(import.meta.url);
const knipEntrypoint = join(dirname(require.resolve("knip")), "..", "bin", "knip.js");
const policyPath = fileURLToPath(new URL("./knip.json", import.meta.url));
const overridePath = join(process.cwd(), "knip.overrides.json");
const policy = readJsonObject(policyPath);
const rawOverrides = existsSync(overridePath) ? readJsonObject(overridePath) : {};
const { issue: _issue, ...overrides } = rawOverrides;
const policyRules = isRecord(policy["rules"]) ? policy["rules"] : {};
const overrideRules = isRecord(overrides["rules"]) ? overrides["rules"] : {};
const config = {
    ...policy,
    ...overrides,
    rules: {
        ...policyRules,
        ...overrideRules,
        cycles: "error",
    },
};
const configDirectory = mkdtempSync(join(tmpdir(), "repo-quality-knip-"));
const configPath = join(configDirectory, "knip.json");
writeFileSync(configPath, `${JSON.stringify(config, undefined, 2)}\n`);
const commands = [
    ["knip", "--config", configPath],
    ["knip --strict", "--strict", "--config", configPath],
];
try {
    for (const [label, ...args] of commands) {
        console.warn(`repo-quality: ${label}`);
        const result = spawnSync(process.execPath, [knipEntrypoint, ...args], {
            cwd: process.cwd(),
            stdio: "inherit",
        });
        if (result.error)
            throw result.error;
        if (result.status !== 0)
            process.exitCode = result.status ?? 1;
    }
}
finally {
    // @fleet-allow-raw-delete: teardown of the knip config temp directory this process created
    rmSync(configDirectory, { force: true, recursive: true });
}
