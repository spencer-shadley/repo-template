#!/usr/bin/env node
// @generated from changed-lint/cli.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import { runChangedLint } from "./index.mjs";
const verdict = runChangedLint(process.argv.slice(2), process.cwd());
(verdict.verdict === "pass" ? process.stdout : process.stderr).write(`${verdict.detail}\n`);
process.exitCode = verdict.exitCode;
