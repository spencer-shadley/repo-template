import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";

const hook = new URL("./register.mjs", import.meta.url).href;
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
spawnSync(process.execPath, ["--import", ${JSON.stringify(hook)}, "--input-type=module", "-e", ${JSON.stringify(`process.stdout.write("+" + (await import(${JSON.stringify(specifier)})).marker)`)}], { stdio: "inherit", windowsHide: true });
`);
  const clean = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "", ...env };
  return spawnSync(process.execPath, ["--import", hook, "main.mjs"], { cwd: path.join(root, consumer), env: clean, encoding: "utf8", windowsHide: true });
}

sibling("code/repos/infra", "canonical");
sibling("immutable", "immutable");

void test("registration preserves NODE_OPTIONS for the caller and unrelated children", () => {
  write("options/main.mjs", `import { execFileSync } from "node:child_process";
const child = execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env.NODE_OPTIONS ?? null))"], { windowsHide: true });
process.stdout.write(JSON.stringify([process.env.NODE_OPTIONS, JSON.parse(child.toString())]));`);
  const env = { ...process.env };
  delete env["NODE_OPTIONS"];
  for (const options of [undefined, "", "--no-warnings"]) {
    if (options !== undefined) env["NODE_OPTIONS"] = options;
    const result = spawnSync(process.execPath, ["--import", hook, "main.mjs"], { cwd: path.join(root, "options"), env, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, JSON.stringify([options, options]));
  }
});

void test("resolves from a canonical repos/infra checkout", () => {
  assert.equal(load("code/repos/infra/consumer", "pool-pacing/policy/scope").stdout, "canonical+canonical");
});

void test("resolves from an isolated worktree through FLEET_CODE_ROOT", () => {
  const result = load("worktrees/a/consumer", "pool-pacing/policy/scope", { FLEET_CODE_ROOT: path.join(root, "code") });
  assert.equal(result.stdout, "canonical+canonical", result.stderr);
});

void test("a leftover checkout beside an isolated worktree never stands in for a dependency", () => {
  sibling("flat", "leftover");
  assert.equal(load("flat/a", "pool-pacing/policy/scope", { FLEET_CODE_ROOT: path.join(root, "code") }).stdout, "canonical+canonical");
  const absent = load("flat/a", "pool-pacing/policy/scope");
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /no sibling checkout of pool-pacing/);
});

void test("an importer in a private Code checkout uses the siblings beside it, not the host's", () => {
  sibling("private/repos/infra", "private");
  write("private/repos/infra/consumer/package.json", JSON.stringify({ name: "consumer", type: "module" }));
  write("private/repos/infra/consumer/lib.mjs", `export { marker } from "pool-pacing/policy/scope";\n`);
  assert.equal(load("private", "./repos/infra/consumer/lib.mjs", { CODE_ROOT: path.join(root, "code") }).stdout, "private+private");
});

void test("an installed package that names itself stays inside its own copy", () => {
  write("installed/package.json", JSON.stringify({ name: "pool-pacing", type: "module", exports: { "./policy/*": "./dist/policy/*.js" } }));
  write("installed/dist/policy/scope.js", `export const marker = "installed";\n`);
  write("installed/main.mjs", `import { createRequire } from "node:module";
process.stdout.write((await import("pool-pacing/policy/scope")).marker + "+" + createRequire(new URL("package.json", import.meta.url))("pool-pacing/policy/scope").marker);`);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: path.join(root, "code"), CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--import", hook, "main.mjs"], { cwd: path.join(root, "installed"), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "installed+installed", result.stderr);
});

void test("brief compilation resolves the promoted launcher from a workspace-linked package", () => {
  const name = "@spencer-shadley/cli-wrappers";
  const port = `${name}/launcher-bootstrap`;
  const entry = "dist/lib/launcher/launcher-bootstrap.js";
  const manifest = JSON.stringify({ name, type: "module", exports: { "./launcher-bootstrap": `./${entry}` } });
  const checkout = "brief-code/repos/infra/cli-wrappers";
  const workspace = "promoted workspace/cli-wrappers";
  write(`${checkout}/package.json`, manifest);
  write(`${checkout}/${entry}`, 'export const marker = "sibling";');
  write(`${workspace}/package.json`, manifest);
  write(`${workspace}/${entry}`, 'export const marker = "promoted";');
  const selected = path.join(root, "install.versions", "current", "node_modules", name);
  mkdirSync(path.dirname(selected), { recursive: true });
  symlinkSync(path.join(root, workspace), selected, process.platform === "win32" ? "junction" : "dir");

  // Code's bootstrap uses a synthetic require rooted at the selected package's
  // manifest, then checks the resolved entry against the real package directory.
  const script = `
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const selected = ${JSON.stringify(selected)};
const load = createRequire(path.join(selected, "package.json"));
const entry = load.resolve(${JSON.stringify(port)});
assert.equal(path.relative(realpathSync(selected), realpathSync(entry)), ${JSON.stringify(path.normalize(entry))});
assert.equal(load(entry).marker, "promoted");
assert.equal((await import(${JSON.stringify(port)})).marker, "sibling");
`;
  const env = { ...process.env, NODE_OPTIONS: `--import=${hook}`, FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: path.join(root, "brief-code"), CODE_ROOT: "" };
  const linked = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env, encoding: "utf8", windowsHide: true });
  assert.equal(linked.status, 0, linked.stderr);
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

void test("the kit resolves itself from a checkout with any folder name", () => {
  const checkout = "01a2be42-c6f8-7f31-92db-fc2720fdbf34";
  write(`${checkout}/packages/repo-quality/package.json`, JSON.stringify({ type: "module", exports: "./index.mjs" }));
  write(`${checkout}/packages/repo-quality/index.ts`, `export const marker = "own";\n`);
  write(`${checkout}/main.mjs`, `process.stdout.write((await import("@spencer-shadley/repo-quality")).marker);`);
  const copy = path.join(root, checkout, "packages/repo-quality/fleet-sibling-resolve/register.mjs");
  mkdirSync(path.dirname(copy), { recursive: true });
  copyFileSync(new URL(hook), copy);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--import", pathToFileURL(copy).href, "main.mjs"], { cwd: path.join(root, checkout), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "own", result.stderr);
});

void test("relative .js imports inside redirected sibling .ts sources resolve to .ts without hiding real .js files", () => {
  const base = "rel-ts/repos/infra";
  write(`${base}/cli-wrappers/package.json`, JSON.stringify({ type: "module", exports: { "./entry": "./dist/entry.js" } }));
  write(`${base}/cli-wrappers/src/helper.ts`, `export const fromTs: string = "ts-helper";\n`);
  write(`${base}/cli-wrappers/src/real.js`, `export const fromJs = "real-js";\n`);
  write(`${base}/cli-wrappers/src/real.ts`, `export const fromJs: string = "shadowed-ts";\n`);
  write(`${base}/cli-wrappers/src/entry.ts`, `import { fromTs } from "./helper.js";\nimport { fromJs } from "./real.js";\nexport const marker: string = \`\${fromTs}:\${fromJs}\`;\n`);
  const result = load("rel-ts/repos/infra/consumer", "@spencer-shadley/cli-wrappers/entry");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "ts-helper:real-js+ts-helper:real-js", result.stderr);

  write(`${base}/cli-wrappers/src/broken.ts`, `import "./absent.js";\nexport const marker = "never";\n`);
  write(`${base}/cli-wrappers/package.json`, JSON.stringify({ type: "module", exports: { "./entry": "./dist/entry.js", "./broken": "./dist/broken.js" } }));
  const broken = load("rel-ts/repos/infra/consumer", "@spencer-shadley/cli-wrappers/broken");
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /ERR_MODULE_NOT_FOUND/);
});

void test("prefers an existing dist/ build over non-strip-only src/ TypeScript (parameter properties)", () => {
  const base = "built-dist/repos/infra";
  write(`${base}/model-gateway/packages/gateway-core/package.json`, JSON.stringify({ type: "module", exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } } }));
  write(`${base}/model-gateway/packages/gateway-core/dist/index.js`, `export const marker = "built-dist";\n`);
  write(`${base}/model-gateway/packages/gateway-core/src/index.ts`, `export class Boom { constructor(readonly code: string) {} }\nexport const marker = "raw-src";\n`);
  const result = load("built-dist/repos/infra/consumer", "@model-gateway/core");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "built-dist+built-dist", result.stderr);
});

void test("passthrough and relative imports survive a caller that poisons Array methods (#630)", () => {
  write("poisoned/plain.mjs", "export const ok = 1;\n");
  write("poisoned/helper.ts", "export const ok: number = 1;\n");
  write("poisoned/relative.ts", `export { ok } from "./helper.js";\n`);
  write("poisoned/node_modules/@scope/dep/package.json", JSON.stringify({ name: "@scope/dep", type: "module", exports: "./index.mjs" }));
  write("poisoned/node_modules/@scope/dep/index.mjs", "export const ok = 1;\n");
  const specifiers = ["node:os", pathToFileURL(path.join(root, "poisoned/plain.mjs")).href, "@scope/dep", "./relative.ts"];
  write("poisoned/warm.ts", "export {};\n");
  // The first .ts import loads Node's own type stripper, which calls Array methods itself.
  write("poisoned/main.mjs", `await import("./warm.ts");
const names = ["map", "filter", "join", "push", "slice", "includes", Symbol.iterator];
const originals = new Map(names.map((name) => [name, Array.prototype[name]]));
const specifiers = ${JSON.stringify(specifiers)};
let loaded = 0;
try {
  for (let i = 0; i < names.length; i += 1) Array.prototype[names[i]] = () => { throw new Error("poisoned:" + String(names[i])); };
  for (let i = 0; i < specifiers.length; i += 1) { await import(specifiers[i]); loaded += 1; }
} finally {
  for (let i = 0; i < names.length; i += 1) Array.prototype[names[i]] = originals.get(names[i]);
}
process.stdout.write(String(loaded));
`);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: "", CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--import", hook, "main.mjs"], { cwd: path.join(root, "poisoned"), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "4", result.stderr);
});

void test("a resolved sibling subpath loads while a caller poisons Array methods (#630)", () => {
  // A built dist/*.js keeps the sibling off the TypeScript stripper, which itself calls Array methods on first load.
  write("code/repos/infra/pool-pacing/dist/policy/scope.js", "export const marker = \"canonical\";\n");
  write("poisoned-sibling/warm.ts", "export {};\n");
  write("poisoned-sibling/main.mjs", `await import("./warm.ts");
const names = ["map", "filter", "join", "push", "slice", "includes", "find", "flatMap", "indexOf", Symbol.iterator];
const originals = new Map(names.map((name) => [name, Array.prototype[name]]));
let marker;
try {
  for (let i = 0; i < names.length; i += 1) Array.prototype[names[i]] = () => { throw new Error("poisoned:" + String(names[i])); };
  marker = (await import("@spencer-shadley/pool-pacing/policy/scope")).marker;
} finally {
  for (let i = 0; i < names.length; i += 1) Array.prototype[names[i]] = originals.get(names[i]);
}
process.stdout.write(marker);
`);
  const env = { ...process.env, NODE_OPTIONS: "", FLEET_SIBLING_ROOT: "", FLEET_CODE_ROOT: path.join(root, "code"), CODE_ROOT: "" };
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--import", hook, "main.mjs"], { cwd: path.join(root, "poisoned-sibling"), env, encoding: "utf8", windowsHide: true });
  assert.equal(result.stdout, "canonical", result.stderr);
});
