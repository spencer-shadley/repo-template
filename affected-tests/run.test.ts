// @hermetic-boundary reason="every Git and CLI call passes the env built by buildHermeticTestEnvironment() for this test's temp root; the helpers receive it as a parameter, which the lint cannot trace"
// repo-template#549: fleet-test-affected argument parsing, universe filtering and the CLI against temp repositories.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RUNNER_PREFIX } from "../hermetic-test-preload/lifetime.ts";
import { buildHermeticTestEnvironment } from "../hermetic-test-preload/env.ts";
import { parseAffectedArgs, parseRunMap, toRunPath, UsageError } from "./args.ts";
import { parsePorcelainZ } from "./git.ts";
import { expandUniverse, planAffectedRun, testWidth } from "./run.ts";

const CLI = fileURLToPath(new URL("cli.ts", import.meta.url));

void test("arguments: globs are the universe, value flags take the next word even when it starts with --", () => {
  const options = parseAffectedArgs([
    "tests/**/*.test.ts", "--base", "origin/dev", "--node-arg", "--experimental-strip-types", "--node-arg=--import=./x.ts",
    "--run-map", "tests/=dist/tests/", "--list", "--timeout-seconds=30", "src/*.test.ts",
  ]);
  assert.deepEqual(options.patterns, ["tests/**/*.test.ts", "src/*.test.ts"]);
  assert.equal(options.baseRef, "origin/dev");
  assert.deepEqual(options.nodeArgs, ["--experimental-strip-types", "--import=./x.ts"]);
  assert.deepEqual(options.runMap, { from: "tests/", to: "dist/tests/" });
  assert.equal(options.list, true);
  assert.equal(options.all, false);
  assert.equal(options.timeoutSeconds, 30);
  assert.equal(options.files, null);
});

void test("arguments: --files turns later positionals into files; bad input is a usage error", () => {
  const options = parseAffectedArgs(["--files", "a.test.ts", "--node-arg", "--no-warnings", "b.test.ts"]);
  assert.deepEqual(options.files, ["a.test.ts", "b.test.ts"]);
  assert.deepEqual(options.patterns, []);
  assert.deepEqual(options.nodeArgs, ["--no-warnings"]);
  assert.throws(() => parseAffectedArgs(["--bogus"]), UsageError);
  assert.throws(() => parseAffectedArgs(["--base"]), UsageError);
  assert.throws(() => parseAffectedArgs(["--all", "--files", "a.test.ts"]), UsageError);
  assert.throws(() => parseAffectedArgs(["--timeout-seconds", "0"]), UsageError);
  assert.throws(() => parseRunMap("=dist/"), UsageError);
});

void test("run map: a source test runs as its compiled output", () => {
  const map = parseRunMap("tests/=dist/tests/");
  assert.equal(toRunPath("tests/a/b.test.ts", map), "dist/tests/a/b.test.js");
  assert.equal(toRunPath("tests/c.test.mts", map), "dist/tests/c.test.mjs");
  assert.equal(toRunPath("src/d.test.ts", map), "src/d.test.ts");
  assert.equal(toRunPath("tests/a.test.ts", null), "tests/a.test.ts");
});

void test("porcelain -z: renames yield the new and the old path", () => {
  assert.deepEqual(parsePorcelainZ("R  new.ts\0old.ts\0 M a.ts\0?? dir/b.ts\0"), ["new.ts", "old.ts", "a.ts", "dir/b.ts"]);
});

void test("universe: globs expand with ** and skip node_modules; an unmatched glob is reported", () => {
  const { root } = buildHermeticTestEnvironment({ prefix: "rq-affected-universe-" });
  try {
    for (const file of ["tests/a.test.ts", "tests/deep/b.test.ts", "node_modules/x/c.test.ts", "src/c.ts"]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), "", "utf8");
    }
    const universe = expandUniverse(["tests/**/*.test.ts", "**/*.test.ts", "missing/*.test.ts"], root);
    assert.deepEqual(universe.files, ["tests/a.test.ts", "tests/deep/b.test.ts"]);
    assert.deepEqual(universe.unmatched, ["missing/*.test.ts"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("plan: only universe files run, relative to the working directory, through the run map", () => {
  const selection = {
    tests: ["pkg/tests/a.test.ts", "pkg/tests/b.test.ts", "other/c.test.ts"],
    selfchecks: ["pkg/tests/d.selfcheck.ts"],
    reasons: {
      "pkg/tests/a.test.ts": { edge: "import" as const, from: "pkg/src/a.ts" },
      "pkg/tests/b.test.ts": { edge: "changed" as const, from: "pkg/tests/b.test.ts" },
      "other/c.test.ts": { edge: "changed" as const, from: "other/c.test.ts" },
      "pkg/tests/d.selfcheck.ts": { edge: "reference" as const, from: "pkg/src/a.ts" },
    },
    changedPaths: [],
  };
  assert.deepEqual(planAffectedRun(selection, ["tests/a.test.ts", "tests/d.selfcheck.ts"], "pkg", null), [
    { file: "tests/a.test.ts", reason: "import from pkg/src/a.ts" },
    { file: "tests/d.selfcheck.ts", reason: "reference from pkg/src/a.ts" },
  ]);
  assert.deepEqual(planAffectedRun(selection, ["dist/tests/b.test.js"], "pkg", parseRunMap("tests/=dist/tests/")), [
    { file: "dist/tests/b.test.js", reason: "changed from pkg/tests/b.test.ts" },
  ]);
  assert.deepEqual(planAffectedRun(selection, ["other/c.test.ts"], "", null), [{ file: "other/c.test.ts", reason: "changed from other/c.test.ts" }]);
});

interface Fixture {
  root: string;
  env: NodeJS.ProcessEnv;
  clone: string;
}

function mustGit(cwd: string, env: NodeJS.ProcessEnv, args: string[]): void {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stdout}${result.stderr}`);
}

function write(dir: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text, "utf8");
}

const PASSING = (body: string): string => `import test from "node:test";\n${body}\nvoid test("passes", () => {});\n`;

function withRepo(run: (fixture: Fixture) => void): void {
  // This fixture adds a repo above the simulated gate. Give it the runner's socket budget too.
  const { root, env } = buildHermeticTestEnvironment({ prefix: RUNNER_PREFIX });
  try {
    const seed = path.join(root, "seed");
    mkdirSync(seed, { recursive: true });
    mustGit(seed, env, ["init", "--initial-branch=master"]);
    write(seed, "src/core.ts", "export const core = 1;\n");
    write(seed, "src/core.test.ts", PASSING('import { core } from "./core.ts";\nvoid core;'));
    write(seed, "src/other.test.ts", PASSING(""));
    write(seed, "extra/core.test.ts", PASSING('import "../src/core.ts";'));
    write(seed, "pkg/lib/x.ts", "export const x = 1;\n");
    write(seed, "pkg/test/x.test.ts", PASSING('import "../lib/x.ts";'));
    mustGit(seed, env, ["add", "."]);
    mustGit(seed, env, ["commit", "-m", "seed"]);
    const origin = path.join(root, "origin.git");
    const clone = path.join(root, "clone");
    mustGit(root, env, ["clone", "--bare", seed, origin]);
    mustGit(root, env, ["clone", origin, clone]);
    run({ root, env, clone });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function cli(cwd: string, env: NodeJS.ProcessEnv, args: string[], nodeArgs: string[] = []): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, [...nodeArgs, CLI, ...args], { cwd, env, encoding: "utf8", timeout: 120_000 });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

void test("cli: tests use installed packages by default and sibling resolution on explicit opt-in", () => {
  withRepo(({ clone, env }) => {
    write(clone, "node_modules/pool-pacing/index.js", "module.exports = 'installed';");
    write(clone, "src/installed.test.ts", PASSING(`import assert from "node:assert/strict";
import marker from "pool-pacing";
assert.equal(marker, "installed");`));
    const installed = cli(clone, env, ["--files", "src/installed.test.ts"]);
    assert.equal(installed.status, 0, installed.out);
    const hook = new URL("../fleet-sibling-resolve/register.mjs", import.meta.url);
    write(clone, "checkout hook/fleet-sibling-resolve.mjs", `import "${hook.href}"; globalThis.checkoutHook = true;`);
    write(clone, "src/sibling.test.ts", PASSING(`import assert from "node:assert/strict";
assert.equal(globalThis.checkoutHook, true);
import.meta.resolve("@repo-template/adoption-shell/index.js");`));
    const sibling = cli(clone, env, ["--files", "src/sibling.test.ts"], ["--import=./checkout hook/fleet-sibling-resolve.mjs"]);
    assert.equal(sibling.status, 0, sibling.out);
  });
});

void test("cli: a clean tree selects nothing and exits 0", () => {
  withRepo(({ env, clone }) => {
    const result = cli(clone, env, ["src/*.test.ts", "extra/*.test.ts"]);
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /fleet-test-affected: no affected tests for 0 changed path\(s\)/);
  });
});

void test("cli: a changed source runs only its universe tests; --list runs nothing", () => {
  withRepo(({ env, clone }) => {
    write(clone, "src/core.ts", "export const core = 2;\n");
    const listed = cli(clone, env, ["src/*.test.ts", "--list"]);
    assert.equal(listed.status, 0, listed.out);
    assert.match(listed.out, /1 of 2 test file\(s\) affected by 1 changed path\(s\) vs origin\/master/);
    assert.match(listed.out, / {2}src\/core\.test\.ts {2}\(import from src\/core\.ts\)/);
    assert.doesNotMatch(listed.out, /other\.test\.ts|extra\/core\.test\.ts|PASS/);
    const ran = cli(clone, env, ["src/*.test.ts"]);
    assert.equal(ran.status, 0, ran.out);
    assert.match(ran.out, /PASS src\/core\.test\.ts/);
    assert.match(ran.out, /1 passed, 0 failed \(1 file\(s\)\)/);
  });
});

void test("cli: a failing affected file fails the run; --all and --files run what they name", () => {
  withRepo(({ root, env, clone }) => {
    write(clone, "src/broken.test.ts", 'import test from "node:test";\nvoid test("fails", () => { throw new Error("boom"); });\n');
    const failed = cli(clone, env, ["src/*.test.ts"]);
    assert.equal(failed.status, 1, failed.out);
    assert.match(failed.out, /failed: src\/broken\.test\.ts/);
    rmSync(path.join(clone, "src/broken.test.ts"));
    const all = cli(clone, env, ["src/*.test.ts", "extra/*.test.ts", "--all"]);
    assert.equal(all.status, 0, all.out);
    assert.match(all.out, /3 passed, 0 failed \(3 file\(s\)\)/);
    write(root, "preload.mjs", 'import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("marker.txt", import.meta.url), "loaded");\n');
    const files = cli(clone, env, ["--files", "src/other.test.ts", "--node-arg", `--import=${pathToFileURL(path.join(root, "preload.mjs")).href}`]);
    assert.equal(files.status, 0, files.out);
    assert.match(files.out, /1 passed, 0 failed \(1 file\(s\)\)/);
    assert.equal(existsSync(path.join(root, "marker.txt")), true, "--node-arg reaches the child");
    assert.equal(cli(clone, env, ["--files", "src/missing.test.ts"]).status, 2);
    assert.equal(cli(clone, env, ["--files", "src"]).status, 2, "a directory never reaches node --test");
  });
});

void test("cli: each test file gets its own owner-marked temp root, removed with it, so a leaked mkdtemp leaves nothing behind", () => {
  withRepo(({ root, env, clone }) => {
    const record = path.join(root, "leaked.txt");
    write(clone, "src/leaks.test.ts", PASSING(`import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
writeFileSync(${JSON.stringify(record)}, mkdtempSync(join(tmpdir(), "leaky-")) + "|" + String(existsSync(join(tmpdir(), ".fleet-hermetic-owner"))));`));
    const result = cli(clone, env, ["--files", "src/leaks.test.ts"]);
    assert.equal(result.status, 0, result.out);
    const [leaked = "", marked] = readFileSync(record, "utf8").split("|", 2);
    const shared = env["TMPDIR"] ?? "";
    assert.equal(path.dirname(path.dirname(leaked)), shared, leaked);
    assert.ok(path.basename(path.dirname(leaked)).startsWith(RUNNER_PREFIX), leaked);
    assert.equal(marked, "true", "the janitor can tell the live root by its owner marker");
    assert.equal(existsSync(path.dirname(leaked)), false, "the child's temp root goes when the child ends");
    assert.deepEqual(readdirSync(shared).filter((name) => name.startsWith("leaky-") || name.startsWith(RUNNER_PREFIX)), []);
  });
});

void test("Linux: the runner and preload leave room for child IPC under the gate temp root", { skip: process.platform !== "linux" }, () => {
  withRepo(({ clone, env }) => {
    const preload = new URL("../hermetic-test-preload/preload.mjs", import.meta.url);
    const shared = env["TMPDIR"];
    assert.ok(shared);
    write(clone, "src/ipc.test.ts", PASSING(`import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
const temp = tmpdir();
assert.ok(temp.startsWith(${JSON.stringify(shared + path.sep)}));
mkdirSync(join(temp, "tsx-1000"));
const ipc = join(temp, "tsx-1000", "1093338.pipe");
const daemon = join(mkdtempSync(join(temp, "socks-cli-")), "tailscaled.sock");
for (const socket of [ipc, daemon]) {
  assert.ok(Buffer.byteLength(socket) <= 107, socket);
  const server = createServer();
  server.listen(socket);
  await once(server, "listening");
  assert.ok(existsSync(socket));
  server.close();
  await once(server, "close");
}`));
    const result = cli(clone, env, ["--node-arg=--import=" + preload.href, "--files", "src/ipc.test.ts"]);
    assert.equal(result.status, 0, result.out);
  });
});

/** Blocks this thread for `ms` without a busy loop. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

void test("cli: a timed-out file is killed with the test process node --test started for it", () => {
  withRepo(({ root, env, clone }) => {
    // The test file runs in a grandchild of the runner; a heartbeat that keeps changing after the run means it leaked.
    const beat = path.join(root, "heartbeat.txt");
    write(clone, "src/hang.test.ts", [
      'import { writeFileSync } from "node:fs";',
      'import test from "node:test";',
      `const beat = ${JSON.stringify(beat)};`,
      'void test("hangs", async () => {',
      '  setInterval(() => { writeFileSync(beat, [process.pid, Date.now()].join(" ")); }, 50);',
      "  await new Promise(() => {});",
      "});",
      "",
    ].join("\n"));
    try {
      const result = cli(clone, env, ["--files", "src/hang.test.ts", "--timeout-seconds", "3"]);
      assert.equal(result.status, 1, result.out);
      assert.match(result.out, /FAIL src\/hang\.test\.ts \([\d.]+s\) timed out after 3s/);
      assert.equal(existsSync(beat), true, "the hung test started");
      pause(300);
      const before = readFileSync(beat, "utf8");
      pause(500);
      assert.equal(readFileSync(beat, "utf8"), before, "the hung test process stopped with its runner");
    } finally {
      const pid = existsSync(beat) ? Number(readFileSync(beat, "utf8").split(" ", 1)[0]) : 0;
      if (pid > 0) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Already gone: the expected case.
        }
      }
    }
  });
});

void test("cli --gate: edited tests run first, and the base rerun runs exactly the tip's failed files that exist there", () => {
  withRepo(({ root, env, clone }) => {
    const failing = (name: string): string => `import test from "node:test";\nvoid test(${JSON.stringify(name)}, () => { throw new Error("boom"); });\n`;
    write(clone, "src/core.ts", "export const core = 2;\n");
    write(clone, "src/other.test.ts", failing("edited"));
    write(clone, "src/new.test.ts", failing("added"));
    const tip = cli(clone, env, ["src/*.test.ts", "--gate"]);
    assert.equal(tip.status, 1, tip.out);
    assert.match(tip.out, /new\.test\.ts {2}\(changed[^\n]*\n {2}src\/other\.test\.ts {2}\(changed[^\n]*\n {2}src\/core\.test\.ts {2}\(import/);
    const stages = [...tip.out.matchAll(/^@@AO_LAND_GATE_STAGE@@(.+)$/gm)].map((match): unknown => JSON.parse(match[1] ?? ""));
    assert.deepEqual(new Set(stages.map((stage) => JSON.stringify(stage))), new Set([
      '{"stageId":"affected:src/core.test.ts","verdict":"pass","artifacts":["src/core.test.ts"]}',
      '{"stageId":"affected:src/new.test.ts","verdict":"fail","artifacts":["src/new.test.ts"]}',
      '{"stageId":"affected:src/other.test.ts","verdict":"fail","artifacts":["src/other.test.ts"]}',
    ]));
    assert.match(tip.out, /failing tests:[^@]*edited[^@]*boom[^@]*\n@@AO_LAND_GATE_STAGE@@\{"stageId":"affected:src\/other/, "a file's report comes right before its stage line");
    const payload = /^## gate-selection: (.+)$/m.exec(tip.out)?.[1] ?? "";

    mustGit(clone, env, ["stash", "--include-untracked"]);
    const pin = path.join(root, "pin.json");
    writeFileSync(pin, payload, "utf8");
    const baseEnv = { ...env, CLI_WRAPPERS_GATE_BASE_SELECTION_FILE: pin };
    const base = cli(clone, baseEnv, ["src/*.test.ts", "--gate"]);
    assert.equal(base.status, 0, base.out);
    assert.match(base.out, /base rerun: 1 of the tip's 2 failed file\(s\) exist here\n {2}src\/other\.test\.ts/);
    assert.match(base.out, /1 passed, 0 failed \(1 file\(s\)\)/);
    assert.doesNotMatch(base.out, /gate-selection/);
    writeFileSync(pin, '{"schema":"something-else"}', "utf8");
    assert.equal(cli(clone, baseEnv, ["src/*.test.ts", "--gate"]).status, 2, "a foreign selection is an error, not an empty pass");
    assert.doesNotMatch(cli(clone, env, ["src/*.test.ts", "--all"]).out, /AO_LAND_GATE_STAGE/);
  });
});

void test("cli --gate: what a test process prints to stderr as it exits never splits its report from its stage line", () => {
  withRepo(({ root, env, clone }) => {
    write(clone, "src/other.test.ts", 'import test from "node:test";\nvoid test("edited", () => { throw new Error("boom"); });\n');
    // A second reporter that prints a note after the run, as Code's test ledger does when it cannot publish.
    write(root, "ledger.mjs", 'export default async function* (events) { for await (const _ of events); await new Promise((done) => setTimeout(done, 500)); process.stderr.write("late note\\n"); yield ""; }\n');
    const reporters = ["spec", pathToFileURL(path.join(root, "ledger.mjs")).href].flatMap((name) => [`--node-arg=--test-reporter=${name}`, "--node-arg=--test-reporter-destination=stdout"]);
    const { out } = cli(clone, env, ["src/*.test.ts", "--gate", ...reporters]);
    const report = /failing tests:([\s\S]*?)@@AO_LAND_GATE_STAGE@@/.exec(out)?.[1] ?? "";
    assert.match(report, /boom/);
    assert.doesNotMatch(report, /late note/);
    assert.match(out, /late note/, "stderr is still shown");
  });
});

void test("cli: a package directory selects from its own universe with an explicit --base", () => {
  withRepo(({ env, clone }) => {
    mustGit(clone, env, ["switch", "-c", "feature"]);
    write(clone, "pkg/lib/x.ts", "export const x = 2;\n");
    mustGit(clone, env, ["commit", "-am", "change x"]);
    const result = cli(path.join(clone, "pkg"), env, ["test/*.test.ts", "--base", "master", "--list"]);
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /1 of 1 test file\(s\) affected by 1 changed path\(s\) vs master/);
    assert.match(result.out, / {2}test\/x\.test\.ts {2}\(import from pkg\/lib\/x\.ts\)/);
  });
});

function parseObject(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null ? Object.fromEntries(Object.entries(parsed)) : {};
}

void test("cli --gate: a timed-out file emits could-not-execute with reason timeout and is excluded from base-rerun failed selection", () => {
  withRepo(({ env, clone }) => {
    write(clone, "src/hang.test.ts", [
      'import test from "node:test";',
      'void test("hangs", async () => { await new Promise(() => {}); });',
      "",
    ].join("\n"));
    write(clone, "src/fail.test.ts", 'import test from "node:test";\nvoid test("fails", () => { throw new Error("boom"); });\n');
    const result = cli(clone, env, ["--files", "src/hang.test.ts", "src/fail.test.ts", "--gate", "--timeout-seconds", "2"]);
    assert.equal(result.status, 1, result.out);
    const stages = [...result.out.matchAll(/^@@AO_LAND_GATE_STAGE@@(.+)$/gm)].map((match) => parseObject(match[1] ?? "{}"));
    const hangStage = stages.find((stage) => stage["stageId"] === "affected:src/hang.test.ts");
    const failStage = stages.find((stage) => stage["stageId"] === "affected:src/fail.test.ts");
    assert.ok(hangStage, result.out);
    assert.equal(hangStage["verdict"], "could-not-execute");
    assert.equal(hangStage["reason"], "timeout");
    assert.equal(hangStage["budgetSeconds"], 2);
    assert.equal(typeof hangStage["durationMs"], "number");
    assert.deepEqual(failStage, { stageId: "affected:src/fail.test.ts", verdict: "fail", artifacts: ["src/fail.test.ts"] });
    assert.match(result.out, /0 passed, 1 failed, 1 could not execute \(2 file\(s\)\)/);
    assert.match(result.out, /fleet-test-affected: failed: src\/fail\.test\.ts/);
    assert.match(result.out, /fleet-test-affected: could-not-execute: src\/hang\.test\.ts \(timeout\)/);
    const selectionMatch = /^## gate-selection: (.+)$/m.exec(result.out);
    assert.ok(selectionMatch, result.out);
    assert.deepEqual(JSON.parse(selectionMatch[1] ?? ""), {
      schema: "fleet-test-affected.failed-files.v1",
      files: ["src/fail.test.ts"],
    });
  });
});

void test("cli --gate: a run with only timed-out files emits no gate-selection and still exits 1", () => {
  withRepo(({ env, clone }) => {
    write(clone, "src/hang.test.ts", [
      'import test from "node:test";',
      'void test("hangs", async () => { await new Promise(() => {}); });',
      "",
    ].join("\n"));
    const result = cli(clone, env, ["--files", "src/hang.test.ts", "--gate", "--timeout-seconds", "2"]);
    assert.equal(result.status, 1, result.out);
    assert.doesNotMatch(result.out, /## gate-selection:/);
    assert.match(result.out, /0 passed, 0 failed, 1 could not execute \(1 file\(s\)\)/);
  });
});

void test("width scales to a quarter of the host threads, at least 4, bounded by threads and files", () => {
  assert.deepEqual([28, 32, 8, 2].map(cpus => testWidth(100, cpus)), [7, 8, 4, 2]);
  assert.equal(testWidth(3, 32), 3);
  assert.equal(testWidth(0, 32), 1);
});
