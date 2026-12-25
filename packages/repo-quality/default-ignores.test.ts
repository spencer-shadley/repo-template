/** repo-template#594: a repo-local pnpm runtime store must not reach lint and crash land gates. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ESLint } from "eslint";
import { DEFAULT_FLEET_IGNORES, qualityRules } from "./index.ts";

void test("shared lint ignores files inside .pnpm-runtime-store", async () => {
  assert.ok(DEFAULT_FLEET_IGNORES.includes("**/.pnpm-runtime-store/**"));
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: qualityRules() });
  assert.equal(await eslint.isPathIgnored(".pnpm-runtime-store/pkg/index.js"), true);
  assert.equal(await eslint.isPathIgnored("packages/app/.pnpm-runtime-store/pkg/index.js"), true);
  assert.equal(await eslint.isPathIgnored("src/index.js"), false);
});
