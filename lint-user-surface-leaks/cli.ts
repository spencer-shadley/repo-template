#!/usr/bin/env node
import process from "node:process";
import { parseArgs, runLint, selfTest, usage } from "./index.ts";

try {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) {
    selfTest();
  } else {
    process.exitCode = runLint({ root: process.cwd(), configPath: args.configPath });
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("unknown argument") || message.includes("--config requires")) {
    console.error(usage());
  }
  console.error(`user-surface-lint: ${message}`);
  process.exitCode = 2;
}
