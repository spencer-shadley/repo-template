import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseModuleEdges } from "./imports.ts";
import { topLevelSideEffectFree } from "./purity.ts";
import { changedScriptText, selectAffectedTests, type UpstreamInput } from "./select.ts";

/** Selects for `changedPaths`; the base revision is `base`, or the same text as now (a change to function bodies). */
function select(changedPaths: string[], contents: Record<string, string>, changedScripts: string[] = [], upstream?: UpstreamInput, base = contents) {
  return selectAffectedTests({
    changedPaths,
    files: Object.keys(contents).filter((file) => !file.startsWith("node_modules/")),
    ...(upstream ? { upstream } : {}),
    readFile: (file) => {
      const text = contents[file];
      if (text === undefined) throw new Error(`missing ${file}`);
      return text;
    },
    readBaseFile: (file) => base[file],
    changedScripts,
  });
}

/** Writes `files` under a temp root and returns the tests that fail when run with Node. */
function failingTests(files: Record<string, string>): string[] {
  const root = mkdtempSync(path.join(tmpdir(), "affected-589-"));
  try {
    writeFileSync(path.join(root, "package.json"), '{ "type": "module" }');
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    const env = { ...process.env, NODE_OPTIONS: "" };
    return Object.keys(files).filter((file) => file.endsWith(".test.ts") && spawnSync(process.execPath, [path.join(root, file)], { encoding: "utf8", env }).status !== 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("selects tests that import the changed file through any chain", () => {
  const selection = select(["src/core.ts"], {
    "src/core.ts": "export const core = 1;",
    "src/mid.ts": 'import { core } from "./core.ts"; export const mid = core;',
    "src/mid.test.ts": 'import { mid } from "./mid.ts";',
    "src/deep/top.selfcheck.ts": 'import { mid } from "../mid.js";',
    "src/other.test.ts": 'import "./unrelated.ts";',
    "src/unrelated.ts": "",
  });
  assert.deepEqual(selection.tests, ["src/mid.test.ts"]);
  assert.deepEqual(selection.selfchecks, ["src/deep/top.selfcheck.ts"]);
  assert.deepEqual(selection.reasons["src/mid.test.ts"], { edge: "import", from: "src/core.ts" });
});

void test("a trace map adds the runnables only runtime saw, after every static edge", () => {
  const contents: Record<string, string> = {
    "docs/guide.md": "# guide",
    "src/core.ts": "export const core = 1;",
    "src/core.test.ts": 'import { core } from "./core.ts";',
    "tools/corpus-scan.test.ts": 'execFileSync("git", ["ls-files"]);',
  };
  const traceMap = new Map([
    ["docs/guide.md", ["tools/corpus-scan.test.ts", "tools/deleted.test.ts"]],
    ["src/core.ts", ["src/core.test.ts", "tools/corpus-scan.test.ts"]],
  ]);
  const selection = selectAffectedTests({
    changedPaths: ["docs/guide.md", "src/core.ts"],
    files: Object.keys(contents),
    readFile: (file) => contents[file] as string,
    traceMap,
  });
  assert.deepEqual(selection.tests, ["src/core.test.ts", "tools/corpus-scan.test.ts"]);
  assert.deepEqual(selection.reasons["src/core.test.ts"], { edge: "import", from: "src/core.ts" });
  assert.deepEqual(selection.reasons["tools/corpus-scan.test.ts"], { edge: "trace", from: "docs/guide.md" });
  assert.deepEqual(select(["docs/guide.md"], contents).tests, [], "without a map the static edges alone miss the scanner");
  const whole = selectAffectedTests({
    changedPaths: [],
    files: Object.keys(contents),
    readFile: (file) => contents[file] as string,
    upstream: { packages: ["@x/pkg"], listFiles: () => [], changedPackages: ["@x/pkg"] },
    traceMap: new Map([["node_modules/@x/pkg/bin/run.js", ["tools/corpus-scan.test.ts"]], ["node_modules/@x/pkg-other/a.js", ["src/core.test.ts"]]]),
  });
  assert.deepEqual(whole.tests, ["tools/corpus-scan.test.ts"], "a whole-package change unions what the map saw load that package, not a prefix-sharing one");
});

void test("code#14475: a scanner that listed a directory is selected when an entry there is added or removed, not edited", () => {
  const base = ["skills/a/SKILL.md", "skills/b/SKILL.md", "tools/skills-scan.test.ts", "tools/top-scan.test.ts"];
  const baseEntries = new Set([...base, "skills", "skills/a", "skills/b", "tools"]);
  const traceMap = new Map([["skills/", ["tools/skills-scan.test.ts"]], ["skills/a/", ["tools/top-scan.test.ts"]]]);
  const run = (changedPaths: string[], files: string[], inBase: ((file: string) => boolean) | null = (file) => baseEntries.has(file)) => selectAffectedTests({
    changedPaths, files, readFile: () => "", traceMap, ...(inBase ? { inBase } : {}),
  }).tests;
  assert.deepEqual(run(["skills/a/new.md"], [...base, "skills/a/new.md"]), ["tools/top-scan.test.ts"], "an added file changes its directory's listing");
  assert.deepEqual(run(["skills/c/SKILL.md"], [...base, "skills/c/SKILL.md"]), ["tools/skills-scan.test.ts"], "a new directory changes its parent's listing");
  assert.deepEqual(run(["skills/b/SKILL.md"], base.filter((file) => file !== "skills/b/SKILL.md")), ["tools/skills-scan.test.ts"], "removing a directory's last file changes its parent's listing");
  assert.deepEqual(run(["skills/a/SKILL.md"], base), [], "an edit leaves every listing as it was");
  assert.deepEqual(run(["skills/a/SKILL.md"], base, null), ["tools/top-scan.test.ts"], "without the base tree, a changed path may have changed only its own directory's listing");
});

void test("code#14475: a scanner that listed a directory recursively is selected when an entry anywhere under it is added or removed", () => {
  const base = ["skills/a/refs/one.md", "tools/deep-scan.test.ts"];
  const baseEntries = new Set([...base, "skills", "skills/a", "skills/a/refs", "tools"]);
  const traceMap = new Map([["skills/**", ["tools/deep-scan.test.ts"]]]);
  const run = (changedPaths: string[], files: string[]) => selectAffectedTests({
    changedPaths, files, readFile: () => "", traceMap, inBase: (file) => baseEntries.has(file),
  }).tests;
  assert.deepEqual(run(["skills/a/refs/two.md"], [...base, "skills/a/refs/two.md"]), ["tools/deep-scan.test.ts"], "an added file two levels down");
  assert.deepEqual(run(["skills/a/refs/one.md"], ["tools/deep-scan.test.ts"]), ["tools/deep-scan.test.ts"], "a removed file");
  assert.deepEqual(run(["skills/a/refs/one.md"], base), [], "an edit");
  assert.deepEqual(run(["docs/new.md"], [...base, "docs/new.md"]), [], "an addition outside the listed tree");
});

void test("a changed test or selfcheck selects itself", () => {
  const selection = select(["a/x.test.ts", "a/y.selfcheck.ts"], { "a/x.test.ts": "", "a/y.selfcheck.ts": "" });
  assert.deepEqual(selection.tests, ["a/x.test.ts"]);
  assert.deepEqual(selection.selfchecks, ["a/y.selfcheck.ts"]);
  assert.equal(selection.reasons["a/x.test.ts"]?.edge, "changed");
});

void test("selects tests that name a spawned script or a data file", () => {
  const selection = select(["tools/run-thing.ts", "contracts/thing-map.json"], {
    "tools/run-thing.ts": "",
    "contracts/thing-map.json": "{}",
    "tools/spawn.test.ts": 'spawnSync(process.execPath, [path.join(here, "run-thing.ts")]);',
    "tools/map.test.ts": 'readFileSync("contracts/thing-map.json", "utf8");',
    "tools/quiet.test.ts": 'readFileSync("other.json");',
  });
  assert.deepEqual(selection.tests, ["tools/map.test.ts", "tools/spawn.test.ts"]);
});

void test("a reference to an importer of the changed file selects the referrer", () => {
  const selection = select(["lib/shared.ts"], {
    "lib/shared.ts": "",
    "bin/command.ts": 'import "../lib/shared.ts";',
    "bin/command-cli.test.ts": 'spawnSync("node", ["bin/command.ts"]);',
  });
  assert.deepEqual(selection.reasons["bin/command-cli.test.ts"], { edge: "reference", from: "bin/command.ts (via lib/shared.ts)" });
});

void test("a basename shared by several files only matches with its parent directory", () => {
  const files = {
    "skills/alpha/SKILL.md": "",
    "skills/beta/SKILL.md": "",
    "skills/alpha.test.ts": 'read("skills/alpha/SKILL.md");',
    "skills/generic.test.ts": 'read("SKILL.md");',
    "skills/beta.test.ts": 'read("beta/SKILL.md");',
  };
  assert.deepEqual(select(["skills/alpha/SKILL.md"], files).tests, ["skills/alpha.test.ts"]);
  assert.deepEqual(select(["skills/beta/SKILL.md"], files).tests, ["skills/beta.test.ts"]);
});

void test("a shared top-level basename matches only bare mentions", () => {
  const selection = select(["AGENTS.md"], {
    "AGENTS.md": "",
    "repos/infra/AGENTS.md": "",
    "tests/root.test.ts": 'read(path.join(root, "AGENTS.md"));',
    "tests/leaf.test.ts": 'read("repos/infra/AGENTS.md");',
  });
  assert.deepEqual(selection.tests, ["tests/root.test.ts"]);
});

void test("a fixture change selects the tests beside its fixtures directory", () => {
  const selection = select(["tools/usage/fixtures/case/input.json"], {
    "tools/usage/fixtures/case/input.json": "{}",
    "tools/usage/usage.test.ts": 'const dir = path.join(here, "fixtures");',
    "tools/usage/sub/deeper.test.ts": "",
    "tools/other.test.ts": "",
  });
  assert.deepEqual(selection.tests, ["tools/usage/usage.test.ts"]);
  assert.equal(selection.reasons["tools/usage/usage.test.ts"]?.edge, "fixture");
});

void test("package.json selects only tests its changed scripts name", () => {
  const files = {
    "package.json": "{}",
    "tools/a.test.ts": 'read("package.json");',
    "tools/b.selfcheck.ts": "",
  };
  const selection = select(["package.json"], files, ["node --experimental-strip-types tools/b.selfcheck.ts"]);
  assert.deepEqual(selection.tests, []);
  assert.deepEqual(selection.selfchecks, ["tools/b.selfcheck.ts"]);
  assert.equal(selection.reasons["tools/b.selfcheck.ts"]?.edge, "script");
});

void test("a deleted file still selects the tests that import it", () => {
  const selection = select(["src/gone.ts"], { "src/user.test.ts": 'import "./gone.ts";' });
  assert.deepEqual(selection.tests, ["src/user.test.ts"]);
});

void test("an unrelated change selects nothing", () => {
  assert.deepEqual(select(["docs/note.md"], { "docs/note.md": "", "src/a.test.ts": "" }).tests, []);
});

void test("changedScriptText returns only new or edited script commands", () => {
  const base = { scripts: { keep: "node a.ts", edit: "node b.ts", gone: "node c.ts" } };
  const current = { scripts: { keep: "node a.ts", edit: "node b2.ts", add: "node d.ts" } };
  assert.deepEqual(changedScriptText(base, current), ["node b2.ts", "node d.ts"]);
  assert.deepEqual(changedScriptText(null, { scripts: { x: "y" } }), ["y"]);
});

void test("a dynamic import(modulePath) literal selects the naming file and its direct importers", () => {
  const selection = select(["lane/detect.ts"], {
    "lane/detect.ts": "",
    "checks/coverage.ts": 'const DETECTORS = [{ modulePath: "../lane/detect.ts" }]; // also see "../lane/other.ts"',
    "checks/coverage.selfcheck.ts": 'import { run } from "./coverage.ts";',
    "checks/far.test.ts": 'import "./near.ts";',
    "checks/near.ts": 'import "./coverage.ts";',
    "checks/commented.ts": '// see "../lane/detect.ts": a comment names nothing',
    "checks/commented.selfcheck.ts": 'import "./commented.ts";',
  });
  assert.deepEqual(selection.selfchecks, ["checks/coverage.selfcheck.ts"]);
  assert.deepEqual(selection.tests, []);
  assert.deepEqual(selection.reasons["checks/coverage.selfcheck.ts"], { edge: "literal", from: "checks/coverage.ts (via lane/detect.ts)" });
});

void test("a test naming a directory is selected by changes under it", () => {
  const selection = select(["skills/route/SKILL.md"], {
    "skills/route/SKILL.md": "",
    "skills/route/scripts/a.ts": "",
    "tests/route-docs.test.ts": 'const dir = path.join(root, "skills", "route");',
    "tests/scripts.test.ts": 'readdirSync("skills/route/scripts");',
    "tests/top.test.ts": 'readdirSync("skills");',
  });
  assert.deepEqual(selection.tests, ["tests/route-docs.test.ts"]);
  assert.equal(selection.reasons["tests/route-docs.test.ts"]?.edge, "directory");
});

function upstreamFixture(): { contents: Record<string, string>; upstream: (changedPackages?: string[]) => UpstreamInput } {
  const contents: Record<string, string> = {
    "node_modules/up/package.json": JSON.stringify({ exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" }, "./gate": "./dist/gate/index.js", "./types": "./src/types.ts" } }),
    "node_modules/up/dist/index.js": 'export * from "./core.js";',
    "node_modules/up/dist/core.js": "",
    "node_modules/up/dist/gate/index.js": 'import "../shared.js";',
    "node_modules/up/dist/shared.js": "",
    "node_modules/up/src/types.ts": "",
    "node_modules/down/package.json": JSON.stringify({ exports: { ".": "./index.js" } }),
    "node_modules/down/index.js": 'import { gate } from "up/gate";',
    "node_modules/runner/package.json": "{}",
    "node_modules/runner/preload.ts": 'import "./env.ts";',
    "node_modules/runner/env.ts": "",
    "node_modules/runner/lint.ts": "",
    "src/root.test.ts": 'import { core } from "up";',
    "src/lib.ts": 'import { gate } from "up/gate";',
    "src/lib.test.ts": 'import "./lib.ts";',
    "src/types.test.ts": 'import type { T } from "up/types";',
    "src/down.test.ts": 'import "down";',
    "src/none.selfcheck.ts": "",
  };
  return {
    contents,
    upstream: (changedPackages = []) => ({
      packages: ["up", "down", "runner"],
      changedPackages,
      listFiles: (name) => Object.keys(contents).filter((file) => file.startsWith(`node_modules/${name}/`)),
      runnerPreloads: ["node_modules/runner/preload.ts"],
    }),
  };
}

void test("an upstream file selects importers of the subpaths that load it, through other internal packages", () => {
  const { contents, upstream } = upstreamFixture();
  const gate = select(["node_modules/up/dist/shared.js"], contents, [], upstream());
  assert.deepEqual(gate.tests, ["src/down.test.ts", "src/lib.test.ts"]);
  assert.deepEqual(gate.reasons["src/lib.test.ts"], { edge: "import", from: "up/gate" });
  assert.deepEqual(select(["node_modules/up/dist/core.js"], contents, [], upstream()).tests, ["src/root.test.ts"]);
});

void test("a whole upstream package selects every value importer, never type-only ones", () => {
  const { contents, upstream } = upstreamFixture();
  const selection = select([], contents, [], upstream(["up"]));
  assert.deepEqual(selection.tests, ["src/down.test.ts", "src/lib.test.ts", "src/root.test.ts"]);
  assert.equal(selection.reasons["src/root.test.ts"]?.edge, "package");
});

void test("a change the runner preload loads selects every test and selfcheck; other files of its package do not", () => {
  const { contents, upstream } = upstreamFixture();
  const preload = select(["node_modules/runner/env.ts"], contents, [], upstream());
  assert.deepEqual(preload.tests, ["src/down.test.ts", "src/lib.test.ts", "src/root.test.ts", "src/types.test.ts"]);
  assert.equal(preload.reasons["src/types.test.ts"]?.edge, "runner");
  assert.deepEqual(preload.selfchecks, ["src/none.selfcheck.ts"]);
  assert.equal(preload.reasons["src/none.selfcheck.ts"]?.edge, "runner");
  assert.deepEqual(select(["node_modules/runner/lint.ts"], contents, [], upstream()).tests, []);
});

// repo-template#589: type-only syntax, barrels, escaped namespaces and loose path matches no longer drag in unrelated tests.

void test("type-only imports and re-exports load nothing; inline type-only statements still run the module", () => {
  assert.deepEqual(parseModuleEdges([
    'import type { A } from "./a.ts";',
    'import type B from "./b.ts";',
    'export type { D } from "./d.ts";',
    'export type * from "./f.ts";',
    'type G = typeof import("./g.ts");',
    'let h: import("./h.ts").H;',
    'import type I = require("./i.ts");',
  ].join("\n")), []);
  assert.deepEqual(parseModuleEdges('import { type C } from "./c.ts";\nexport { type E } from "./e.ts";'), [
    { kind: "load", specifier: "./c.ts", names: [] },
    { kind: "reexport", specifier: "./e.ts", names: [] },
  ], "Node strips these to `import {} from`, which still evaluates the module");
  assert.deepEqual(parseModuleEdges('import { type A, b } from "./a.ts";\nimport D, { type E } from "./d.ts";'), [
    { kind: "load", specifier: "./a.ts", names: ["b"] },
    { kind: "load", specifier: "./d.ts", names: ["default"] },
  ]);
  assert.deepEqual(parseModuleEdges('const m = await import("./m.ts");\nuse(m);\nimport("./n.ts").then(run);\nrequire("./r.cjs");'), [
    { kind: "load", specifier: "./r.cjs", names: "*" },
    { kind: "load", specifier: "./m.ts", names: "*" },
    { kind: "load", specifier: "./n.ts", names: "*" },
  ]);
});

void test("a namespace binding read only through members names those members; any other use takes every name", () => {
  assert.deepEqual(parseModuleEdges([
    'import * as owner from "./owner.ts";',
    "// owner is described in prose here, and a URL https://github.com/owner/repo is not a use",
    'owner.run(); owner?.settle(); Reflect.get(owner, "classify"); if ("probe" in owner) owner.probe();',
  ].join("\n")), [{ kind: "load", specifier: "./owner.ts", names: ["classify", "probe", "run", "settle"] }]);
  assert.deepEqual(parseModuleEdges('import * as owner from "./owner.ts";\nbind(owner);'), [{ kind: "load", specifier: "./owner.ts", names: "*" }]);
  assert.deepEqual(parseModuleEdges('const { a, b: c } = await import("./x.ts");'), [{ kind: "load", specifier: "./x.ts", names: ["a", "b"] }]);
  assert.deepEqual(parseModuleEdges('import { a, // see {x}\n b } from "./x.ts";'), [{ kind: "load", specifier: "./x.ts", names: "*" }], "an unreadable clause still loads");
});

void test("a type-only edge reaches nothing past it; every runtime form of a direct import selects", () => {
  const selection = select(["src/changed.ts"], {
    "src/changed.ts": "export type T = 1; export const value = 1;",
    "src/types.ts": 'export type { T } from "./changed.ts";\nexport const own = 1;',
    "src/types.test.ts": 'import { own } from "./types.ts";',
    "src/type-user.ts": 'import type { T } from "./changed.ts";\nexport const typed: T | 0 = 0;',
    "src/type-user.test.ts": 'import { typed } from "./type-user.ts";',
    "src/typeof-user.ts": 'export type M = typeof import("./changed.ts");\nexport const plain = 1;',
    "src/typeof-user.test.ts": 'import { plain } from "./typeof-user.ts";',
    "src/named.test.ts": 'import { value } from "./changed.ts";',
    "src/unused-name.test.ts": 'import { other } from "./changed.ts";',
    "src/bare.test.ts": 'import "./changed.ts";',
    "src/required.test.ts": 'const m = require("./changed.ts");',
    "src/dynamic.test.ts": 'const m = await import("./changed.ts");',
    "src/namespace.test.ts": 'import * as m from "./changed.ts";',
    "src/type-import.test.ts": 'import type { T } from "./changed.ts";',
  });
  assert.deepEqual(selection.tests, [
    "src/bare.test.ts", "src/dynamic.test.ts", "src/named.test.ts", "src/namespace.test.ts", "src/required.test.ts", "src/type-import.test.ts",
    "src/unused-name.test.ts",
  ]);
  assert.equal(selection.reasons["src/named.test.ts"]?.edge, "import");
  assert.deepEqual(selection.reasons["src/type-import.test.ts"], { edge: "reference", from: "src/changed.ts" }, "a test that names the file in any text is still referenced");
});

/** A cli-wrappers#5203-shaped graph: a changed module re-exported by a hub that dozens of modules import for other names. */
function hubFixture(): Record<string, string> {
  const contents: Record<string, string> = {
    "src/lib/retained.ts": "export function retained() {}\nexport function required() {}",
    "src/lib/spawn.ts": "export function run() {}",
    "src/hub.ts": 'export { retained, required } from "./lib/retained.ts";\nexport { run } from "./lib/spawn.ts";',
    "src/index.ts": 'export * from "./hub.ts";\nexport { other } from "./lib/other.ts";',
    "src/lib/other.ts": "export const other = 1;",
    "test/retained.test.ts": 'import { retained } from "../src/lib/retained.ts";',
    "src/caller.ts": 'import { retained } from "./hub.ts";\nexport const call = () => retained();',
    "src/caller-user.ts": 'import { call } from "./caller.ts";\nexport const use = call;',
    "test/caller-user.test.ts": 'import { use } from "../src/caller-user.ts";',
    "test/index-retained.test.ts": 'import { required } from "../src/index.ts";',
    "test/index-other.test.ts": 'import { other, run } from "../src/index.ts";',
    "test/members.test.ts": 'import * as hub from "../src/hub.ts";\nhub.retained();',
    "src/binder.ts": 'import * as hub from "./hub.ts";\nexport const port = bind(hub);',
    "src/binder-user.ts": 'import { port } from "./binder.ts";\nexport const deeper = port;',
    "test/binder-user.test.ts": 'import { deeper } from "../src/binder-user.ts";',
    "test/binder.test.ts": 'import { port } from "../src/binder.ts";',
  };
  for (let index = 0; index < 40; index += 1) {
    contents[`src/commands/command-${String(index)}.ts`] = 'import { run } from "../hub.ts";\nimport * as hub from "../hub.ts";\nexport const go = () => { run(); hub.run(); };';
    contents[`test/commands/command-${String(index)}.test.ts`] = `import { go } from "../../src/commands/command-${String(index)}.ts";`;
  }
  return contents;
}

void test("a hub that re-exports the changed module selects only importers of the names it hands on", () => {
  const selection = select(["src/lib/retained.ts"], hubFixture());
  assert.deepEqual(selection.tests, [
    "test/binder-user.test.ts", "test/binder.test.ts", "test/caller-user.test.ts", "test/index-retained.test.ts", "test/members.test.ts",
    "test/retained.test.ts",
  ]);
  assert.deepEqual(selection.reasons["test/caller-user.test.ts"], { edge: "import", from: "src/lib/retained.ts" }, "a real caller chain is followed to the end");
  assert.deepEqual(selection.reasons["test/binder-user.test.ts"], { edge: "import", from: "src/lib/retained.ts" }, "a handed-on namespace may call any name in it: followed to the end");
  const spawn = select(["src/lib/spawn.ts"], hubFixture());
  assert.equal(spawn.tests.filter((file) => file.startsWith("test/commands/")).length, 40, "the names the commands use still select every one of them");
  assert.ok(spawn.tests.includes("test/index-other.test.ts"));
  assert.ok(!spawn.tests.includes("test/retained.test.ts"));
});

void test("a top level of declarations is side-effect free; one that calls, throws or imports for effect is not", () => {
  for (const source of [
    'import { a } from "./a.ts";\nexport function f() { return a(); }',
    'const MAX = 32 * 1024, RE = /a{2}[/]/u;\nexport const hash = (bytes: string): string => bytes.trim();',
    'export class A { static readonly n = 1; m() { return run(); } }\nexport type T = { a: 1 };\nexport * from "./x.ts";',
    'export const later = async () => {\n  await work();\n};\nconst text = `line\n$' + '{"a"}`;',
  ]) assert.equal(topLevelSideEffectFree(source), true, source);
  for (const source of [
    'export const x = 1;\nthrow new Error("load");', 'import "./polyfill.ts";', "export const x = make();", "main();",
    "export class A { static { run(); } }", "export const m = new Map();", "const t = `$" + "{make()}`;", "(async () => { await go(); })();",
  ]) assert.equal(topLevelSideEffectFree(source), false, source);
});

void test("every test that fails at runtime after a change is selected: barrel loads, inline type loads, handed-on namespaces", () => {
  const files: Record<string, string> = {
    "src/changed.ts": 'export interface Config { a: number }\nexport const changed = 1;\nthrow new Error("changed fails to load");',
    "src/other.ts": "export const other = 1;",
    "src/barrel.ts": 'export { changed } from "./changed.ts";\nexport { other } from "./other.ts";',
    "test/barrel-other.test.ts": 'import { other } from "../src/barrel.ts";\nif (other !== 1) throw new Error("other");',
    "src/consumer.ts": 'import { type Config } from "./changed.ts";\nexport const consume = (config?: Config): number => config?.a ?? 1;',
    "test/consumer.test.ts": 'import { consume } from "../src/consumer.ts";\nconsume();',
    "src/run.ts": 'export function run(): void {\n  throw new Error("run fails");\n}',
    "src/hub.ts": 'export { run } from "./run.ts";\nexport { other } from "./other.ts";',
    "src/apply.ts": "export const apply = (namespace: { run(): void }): void => namespace.run();",
    "src/binder.ts": 'import * as hub from "./hub.ts";\nimport { apply } from "./apply.ts";\nexport const bind = (): void => apply(hub);',
    "src/middle.ts": 'import { bind } from "./binder.ts";\nexport const middle = (): void => bind();',
    "test/middle.test.ts": 'import { middle } from "../src/middle.ts";\nmiddle();',
    "test/hub-other.test.ts": 'import { other } from "../src/hub.ts";\nif (other !== 1) throw new Error("other");',
  };
  const failing = failingTests(files);
  assert.deepEqual(failing, ["test/barrel-other.test.ts", "test/consumer.test.ts", "test/middle.test.ts"]);
  const selected = new Set([...select(["src/changed.ts"], files).tests, ...select(["src/run.ts"], files).tests]);
  for (const file of failing) assert.ok(selected.has(file), `${file} fails but is not selected`);
  assert.ok(!selected.has("test/hub-other.test.ts"), "importers of a barrel's other names stay out when loading the change runs nothing");
  const declarations = { ...files, "src/changed.ts": "export interface Config { a: number }\nexport const changed = 2;" };
  assert.deepEqual(select(["src/changed.ts"], declarations).tests, ["test/consumer.test.ts"], "a side-effect-free change reaches only what loads it directly or uses its names");
  assert.ok(select(["src/changed.ts"], declarations, [], undefined, {}).tests.includes("test/consumer.test.ts"), "a new file has no base effect to lose");
});

void test("a barrel's other importers are selected when loading the change throws, lost an effect, or stops linking", () => {
  const barrel = {
    "src/other.ts": "export const other = 1;",
    "src/barrel.ts": 'export { changed } from "./changed.ts";\nexport { other } from "./other.ts";',
    "test/barrel-other.test.ts": 'import { other } from "../src/barrel.ts";\nif (other !== 1 || (globalThis as { ready?: boolean }).ready !== true) throw new Error("not ready");',
  };
  const before = { ...barrel, "src/ready.ts": "(globalThis as { ready?: boolean }).ready = true;", "src/changed.ts": 'import "./ready.ts";\nexport const changed = 1;' };
  const cases: Record<string, string>[] = [
    { ...before, "src/changed.ts": 'import "./ready.ts";\nexport const changed = missingGlobal;' },
    { ...before, "src/changed.ts": "export const changed = 1;" },
    { ...before, "src/changed.ts": 'import "./ready.ts";\nexport const renamed = 1;' },
  ];
  assert.deepEqual(failingTests(before), []);
  for (const after of cases) {
    assert.deepEqual(failingTests(after), ["test/barrel-other.test.ts"], after["src/changed.ts"]);
    assert.ok(select(["src/changed.ts"], after, [], undefined, before).tests.includes("test/barrel-other.test.ts"), after["src/changed.ts"]);
  }
});

void test("name pruning retains runtime failures through evaluation, linking and namespace spread", () => {
  const leaf = "src/leaf.ts";
  const barrel = "src/barrel.ts";
  const consumer = "test/unrelated-binding.test.ts";
  const common = {
    [leaf]: "export const x = 1;",
    [barrel]: 'export { x } from "./leaf.ts";\nexport const ok = 1;',
    [consumer]: 'import { ok } from "../src/barrel.ts";\nif (ok !== 1) throw new Error("ok changed");',
  };
  const emptyDependency = { ...common, "src/dependency.ts": "export const y = 1;" };
  const activeImporter = {
    ...common,
    [barrel]: 'export { x } from "./active.ts";\nexport const ok = 1;',
    "src/active.ts": 'import { x } from "./leaf.ts";\nif (!x) throw new Error("invalid x");\nexport { x };',
  };
  const indirectLink = {
    ...common,
    [barrel]: 'export { x } from "./middle.ts";\nexport const ok = 1;',
    "src/middle.ts": 'export * from "./leaf.ts";',
  };
  const spread = {
    ...common,
    [consumer]: 'import * as ns from "../src/barrel.ts";\nif (({ ...ns }).x !== 1) throw new Error("spread x changed");',
  };
  const cases = [
    { base: common, change: "export const x = 1n / 0n;" },
    { base: emptyDependency, change: 'import { missing } from "./dependency.ts";\nexport const x = 1;' },
    { base: activeImporter, change: "export const x = 0;" },
    { base: indirectLink, change: "export const y = 1;" },
    { base: spread, change: "export const x = 2;" },
  ];
  for (const { base, change } of cases) {
    const head = { ...base, [leaf]: change };
    assert.deepEqual(failingTests(base), [], change);
    assert.deepEqual(failingTests(head), [consumer], change);
    assert.ok(select([leaf], head, [], undefined, base).tests.includes(consumer), change);
  }
});

void test("a change Node refuses to compile is reached by evaluation: duplicate declarations, reserved bindings, strip-only syntax", () => {
  const leaf = "src/leaf.ts";
  const consumer = "test/unrelated-binding.test.ts";
  // Every revision keeps the same links and exports, so only Node's compile tells them apart.
  const revision = (body: string, box = "constructor(value: number)"): string =>
    `import { a } from "./dependency.ts";\nexport const x = 1;\n${body}\nexport class Box { ${box} { void value; } }`;
  const base = {
    [leaf]: revision(""),
    "src/dependency.ts": "export const a = 1;",
    "src/barrel.ts": 'export { x } from "./leaf.ts";\nexport const ok = 1;',
    [consumer]: 'import { ok } from "../src/barrel.ts";\nif (ok !== 1) throw new Error("ok changed");',
  };
  const changes = [
    revision("const twice = 1;\nconst twice = 2;"),
    revision("function twice() {}\nfunction twice() {}"),
    revision("const arguments = 1;"),
    revision("const yield = 1;"),
    revision("const await = 1;"),
    revision("const a = 2;"),
    revision("", "constructor(private value: number)"),
  ];
  assert.deepEqual(failingTests(base), []);
  const missed: string[] = [];
  for (const change of changes) {
    const head = { ...base, [leaf]: change };
    assert.deepEqual(failingTests(head), [consumer], change);
    if (!select([leaf], head, [], undefined, base).tests.includes(consumer)) missed.push(`head: ${change}`);
    if (!select([leaf], base, [], undefined, head).tests.includes(consumer)) missed.push(`base: ${change}`);
  }
  assert.deepEqual(missed, []);
  assert.ok(!select([leaf], base).tests.includes(consumer), "a change Node compiles at both revisions still prunes by name");
});

void test("a changed hub itself reaches every importer", () => {
  const selection = select(["src/hub.ts"], hubFixture());
  assert.ok(selection.tests.includes("test/binder-user.test.ts"));
  assert.equal(selection.tests.filter((file) => file.startsWith("test/commands/")).length, 40);
});

void test("a written path names the file it resolves to, not every file sharing its basename or suffix", () => {
  const contents: Record<string, string> = {
    "src/owned-command.ts": "",
    "src/health/probe.ts": "",
    "packages/a/src/index.ts": "",
    "packages/b/src/index.ts": "",
    "test/fixture-path.test.ts": 'const modulePath = "/fixture/fhr/src/health/owned-command.ts";',
    "test/joined-elsewhere.test.ts": 'const p = path.join(installRoot, "src", "health", "owned-command.ts");',
    "test/joined-here.test.ts": 'spawnSync(process.execPath, [path.join(root, "src", "owned-command.ts")]);',
    "test/partial.test.ts": 'read(path.join(srcDir, "owned-command.ts"));',
    "packages/a/test/entry.test.ts": 'spawnSync("node", ["src/index.ts"]);',
  };
  assert.deepEqual(select(["src/owned-command.ts"], contents).tests, ["test/joined-here.test.ts", "test/partial.test.ts"]);
  assert.deepEqual(select(["packages/a/src/index.ts"], contents).tests, ["packages/a/test/entry.test.ts"]);
  assert.deepEqual(select(["packages/b/src/index.ts"], contents).tests, [], "a sibling package's src/index.ts is not named");
});

void test("a join names the directory its quoted arguments spell, not a parent of it", () => {
  const contents: Record<string, string> = {
    "src/lib/other.ts": "",
    "src/lib/gh-shim/run.ts": "",
    "test/gh-shim.test.ts": 'const dir = path.join(root, "src", "lib", "gh-shim");',
    "test/all-lib.test.ts": 'const dir = path.join(root, "src", "lib");',
  };
  assert.deepEqual(select(["src/lib/other.ts"], contents).tests, ["test/all-lib.test.ts"]);
  assert.deepEqual(select(["src/lib/gh-shim/run.ts"], contents).tests, ["test/all-lib.test.ts", "test/gh-shim.test.ts"]);
});
