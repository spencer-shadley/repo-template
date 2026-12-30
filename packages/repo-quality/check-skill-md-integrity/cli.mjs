#!/usr/bin/env node
// @generated from check-skill-md-integrity/cli.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import { parseArgs } from "node:util";
import { checkSkillMdIntegrity } from "./index.mjs";
const { values } = parseArgs({
    options: { root: { type: "string", default: process.cwd() } },
});
if (!values.root)
    throw new Error("--root requires a checkout path");
const result = checkSkillMdIntegrity({ repoRoot: values.root });
const output = JSON.stringify(result, null, 2);
if (result.status === "pass") {
    process.stdout.write(output + "\n");
}
else {
    console.error(output);
    process.exitCode = 1;
}
