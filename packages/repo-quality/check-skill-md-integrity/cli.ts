#!/usr/bin/env node
import { parseArgs } from "node:util";
import { checkSkillMdIntegrity } from "./index.ts";

const { values } = parseArgs({
  options: { root: { type: "string", default: process.cwd() } },
});
if (!values.root) throw new Error("--root requires a checkout path");
const result = checkSkillMdIntegrity({ repoRoot: values.root });
const output = JSON.stringify(result, null, 2);
if (result.status === "pass") {
  process.stdout.write(output + "\n");
} else {
  console.error(output);
  process.exitCode = 1;
}
