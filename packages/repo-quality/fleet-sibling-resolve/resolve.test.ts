import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const hook = new URL("../fleet-sibling-resolve.mjs", import.meta.url).href;
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "fleet-resolve-")));
after(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

/** A sibling whose exports name build output, with only TypeScript source on disk. */
function sibling(base: string, marker: string): void {
  write(`${base}/pool-pacing/package.json`, JSON.stringify({ type: "module", exports: { "./policy/*": { types: "./dist/policy/*.d.ts", default: "./dist/policy/*.js" } } }));
  write(`${base}/pool-pacing/src/policy/scope.ts`, `export const marker: string = ${JSON.stringify(marker)};\n`);
}

/** Imports `specifier` from a consumer checkout in a fresh Node process, through a grandchild too. */
function load(consumer: string, specifier: string, env: Record<string, string> = {}) {
  write(`${consumer}/main.mjs`, `import { spawnSync } from "node:child_process";
process.stdout.write((await import(${JSON.stringify(specifier)})).marker);
spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(`process.stdout.write("+" + (await import(${JSON.stringify(specifier)})).marker)`)}], { stdio: "inherit", windowsHide: true });
`);
  const clean = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "", ...env };
  return spawnSync(process.execPath, ["--import", hook, "main.mjs"], { cwd: path.join(root, consumer), env: clean, encoding: "utf8", windowsHide: true });
}

sibling("code/repos/infra", "canonical");
sibling("immutable", "immutable");

void test("resolves from a canonical repos/infra checkout", () => {
  assert.equal(load("code/repos/infra/consumer", "pool-pacing/policy/scope").stdout, "canonical+canonical");
});

void test("resolves from an isolated worktree through FLEET_CODE_ROOT", () => {
  const result = load("worktrees/a/consumer", "pool-pacing/policy/scope", { FLEET_CODE_ROOT: path.join(root, "code") });
  assert.equal(result.stdout, "canonical+canonical", result.stderr);
});

void test("FLEET_SIBLING_ROOT wins over the other roots", () => {
  const env = { FLEET_SIBLING_ROOT: path.join(root, "immutable"), FLEET_CODE_ROOT: path.join(root, "code") };
  assert.equal(load("code/repos/infra/consumer", "pool-pacing/policy/scope", env).stdout, "immutable+immutable");
});

void test("an unknown subpath or missing sibling fails loudly", () => {
  for (const specifier of ["pool-pacing/policy/absent", "pool-pacing/absent", "@spencer-shadley/no-such-repo"]) {
    const result = load("code/repos/infra/consumer", specifier);
    assert.notEqual(result.status, 0, specifier);
    assert.match(result.stderr, /fleet-sibling-resolve: /);
    assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/);
  }
});

void test("the kit itself resolves to its source beside this hook", () => {
  write("kit/main.mjs", `process.stdout.write([
  "@spencer-shadley/repo-quality",
  "@spencer-shadley/repo-quality/affected-tests/select",
  "@repo-template/adoption-shell/index.js",
].map((name) => import.meta.resolve(name).split("/packages/").at(-1)).join(" "));`);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--import", hook, "main.mjs"], { cwd: path.join(root, "kit"), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "repo-quality/index.ts repo-quality/affected-tests/select.ts adoption-shell/src/index.ts", result.stderr);
});

void test("require() resolves too", () => {
  write("code/repos/infra/consumer/req.cjs", `process.stdout.write(require("pool-pacing/policy/scope").marker);`);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--import", hook, "req.cjs"], { cwd: path.join(root, "code/repos/infra/consumer"), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "canonical", result.stderr);
});
