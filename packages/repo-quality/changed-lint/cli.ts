#!/usr/bin/env node
import { runChangedLint } from "./index.ts";

const verdict = runChangedLint(process.argv.slice(2), process.cwd());
(verdict.verdict === "pass" ? process.stdout : process.stderr).write(`${verdict.detail}\n`);
process.exitCode = verdict.exitCode;
