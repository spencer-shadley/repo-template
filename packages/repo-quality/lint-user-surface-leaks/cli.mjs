#!/usr/bin/env node
// @generated from lint-user-surface-leaks/cli.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import process from "node:process";
import { parseArgs, runLint, selfTest, usage } from "./index.mjs";
try {
    const args = parseArgs(process.argv.slice(2));
    if (args.selfTest) {
        selfTest();
    }
    else {
        process.exitCode = runLint({ root: process.cwd(), configPath: args.configPath });
    }
}
catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("unknown argument") || message.includes("--config requires")) {
        console.error(usage());
    }
    console.error(`user-surface-lint: ${message}`);
    process.exitCode = 2;
}
