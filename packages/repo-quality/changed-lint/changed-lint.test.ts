import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildHermeticTestEnvironment } from "../hermetic-test-preload/env.ts";
import { addedLines, lintChangedFiles, originFetchArgs, runChangedLint, type CommandResult } from "./index.ts";

const CLI = fileURLToPath(new URL("cli.ts", import.meta.url));
const NODE_MODULES = fileURLToPath(new URL("../../../node_modules", import.meta.url));
const OK: CommandResult = { ok: true, stdout: "", stderr: "", timedOut: false };
const NO_BASE: CommandResult = { ok: false, stdout: "", stderr: "fatal: no merge base", timedOut: false };
const never = (): never => assert.fail("must not run");

interface Fixture {
  repo: string;
  git: (...args: string[]) => void;
  write: (file: string, text: string) => void;
  lint: (...args: string[]) => { status: number | null; out: string };
}

function mustGit(cwd: string, hermeticEnv: NodeJS.ProcessEnv, args: string[]): void {
  const result = spawnSync("git", args, { cwd, env: hermeticEnv, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stdout}${result.stderr}`);
}

/** A repository whose real ESLint config refuses `debugger`, with `src/a.js` committed on master. */
function withRepo(run: (fixture: Fixture) => void, nodeArgs: string[] = []): void {
  const { root, env } = buildHermeticTestEnvironment({ prefix: "rq-changed-lint-" });
  try {
    const repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): void => {
      mustGit(repo, env, args);
    };
    const write = (file: string, text: string): void => {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text, "utf8");
    };
    symlinkSync(NODE_MODULES, path.join(repo, "node_modules"), "junction");
    git("init", "--initial-branch=master");
    write(".gitignore", "node_modules\n");
    write("eslint.config.mjs", 'export default [{ files: ["**/*.js"], rules: { "no-debugger": "error", "no-empty": "warn" } }];\n');
    write("src/a.js", "debugger;\nexport const a = 1;\n");
    git("add", ".");
    git("commit", "-m", "base");
    git("switch", "-c", "feature");
    run({
      repo, git, write,
      lint: (...args) => {
        const result = spawnSync(process.execPath, [...nodeArgs, CLI, "--base", "master", ...args], { cwd: repo, env, encoding: "utf8", timeout: 120_000 });
        return { status: result.status, out: `${result.stdout}${result.stderr}` };
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void test("cli: an error on an added line fails; the same error on an old line, and warnings, do not", () => {
  withRepo(({ git, write, lint }) => {
    write("eslint.config.mjs", `import.meta.resolve("@repo-template/adoption-shell/index.js");
export default [{ rules: { "no-debugger": "error", "no-empty": "warn" } }];
`);
    write("src/a.js", "debugger;\nexport const a = 1;\nif (a) {}\n");
    git("commit", "-am", "add a clean line");
    const clean = lint("src/a.js", "README.md");
    assert.equal(clean.status, 0, clean.out);
    assert.match(clean.out, /^changed-source-eslint: 0 new errors in 1 changed file\(s\); 1 pre-existing error\(s\) on unchanged lines ignored/);
    write("src/a.js", "debugger;\nexport const a = 1;\ndebugger;\n");
    git("commit", "-am", "add a debugger");
    git("config", "color.ui", "always");
    const refused = lint("src/a.js");
    assert.equal(refused.status, 1, refused.out);
    assert.match(refused.out, /^changed-source-eslint: 1 new error\(s\) on added lines\n {2}src\/a\.js:3 no-debugger /);
  }, ["--import", new URL("../fleet-sibling-resolve/register.mjs", import.meta.url).href]);
});

void test("cli: every line of a new file counts, committed or untracked, whatever its name", () => {
  withRepo(({ git, write, lint }) => {
    // Windows cannot hold a quote in a file name.
    const names = ["src/café b.js", "src/a b/c.js", ...(process.platform === "win32" ? [] : ['src/q"x.js'])];
    for (const name of names) write(name, "debugger;\n");
    git("add", ".");
    git("commit", "-m", "new files");
    for (const name of names) {
      const committed = lint(name);
      assert.equal(committed.status, 1, `${name}: ${committed.out}`);
      assert.ok(committed.out.includes(`${name}:1 no-debugger`), committed.out);
    }
    write("src/lóose.js", "debugger;\n");
    const untracked = lint("src/lóose.js");
    assert.equal(untracked.status, 1, untracked.out);
  });
});

void test("cli: a file that no longer parses fails on the line that broke it", () => {
  withRepo(({ write, lint }) => {
    write("src/a.js", "debugger;\nexport const a = 1;\nexport const = 2;\n");
    const broken = lint("src/a.js");
    assert.equal(broken.status, 1, broken.out);
    assert.match(broken.out, /src\/a\.js:3 parse-error /);
  });
});

void test("cli: docs and deleted files pass without reading git; no paths at all is not a pass", () => {
  withRepo(({ repo, git, lint }) => {
    git("rm", "-q", "src/a.js");
    const deleted = lint("src/a.js", "docs/readme.md");
    assert.equal(deleted.status, 0, deleted.out);
    assert.match(deleted.out, /no changed lintable source files/);
    assert.equal(runChangedLint(["src/a.js"], repo, { runGit: never, runEslint: never }).verdict, "pass");
    const none = lint();
    assert.equal(none.status, 2, none.out);
    assert.match(none.out, /UNABLE: no changed paths/);
  });
});

void test("a missing merge base gets one fetch and one retry, then exits 2 instead of passing", () => {
  withRepo(({ repo }) => {
    const calls: string[] = [];
    let fetched = false;
    const healed = runChangedLint(["src/a.js"], repo, {
      runGit: (_root, args) => {
        calls.push(args[0] === "-c" ? "diff" : String(args[0]));
        if (args[0] === "fetch") fetched = true;
        if (args[0] === "merge-base") return fetched ? { ...OK, stdout: "deadbeef\n" } : NO_BASE;
        return OK;
      },
      runEslint: () => ({ ...OK, stdout: "[]" }),
    });
    assert.equal(healed.verdict, "pass", healed.detail);
    assert.deepEqual(calls, ["merge-base", "fetch", "merge-base", "ls-files", "diff"]);
    const lost = runChangedLint(["src/a.js"], repo, { runGit: () => NO_BASE, runEslint: never });
    assert.equal(lost.exitCode, 2);
    assert.match(lost.detail, /UNABLE: merge-base unavailable/);
  });
});

void test("a git failure, an ESLint crash and a timeout never pass", () => {
  withRepo(({ repo }) => {
    const input = { repoRoot: repo, changedPaths: ["src/a.js"], mergeBaseSha: "abc", budgetMs: 5000 };
    const runGit = (): CommandResult => OK;
    assert.equal(lintChangedFiles(input, { runGit: () => ({ ...NO_BASE, stderr: "boom" }), runEslint: never }).exitCode, 1);
    const crashed = lintChangedFiles(input, { runGit, runEslint: () => ({ ...OK, stderr: "Oops! Something went wrong!" }) });
    assert.equal(crashed.exitCode, 1);
    assert.match(crashed.detail, /ESLint returned no report \(Oops/);
    assert.equal(lintChangedFiles(input, { runGit, runEslint: () => ({ ...OK, ok: false, timedOut: true }) }).exitCode, 124);
    assert.equal(lintChangedFiles(input, { runGit: () => ({ ...OK, ok: false, timedOut: true }), runEslint: never }).exitCode, 124);
  });
});

void test("an error with no line counts when the change added lines; a whole-file error at line 0 does not", () => {
  withRepo(({ repo }) => {
    const report = (message: object): string => JSON.stringify([{ filePath: path.join(repo, "src/a.js"), messages: [{ severity: 2, ruleId: "rule", message: "m", ...message }] }]);
    const lint = (message: object): string => lintChangedFiles({ repoRoot: repo, changedPaths: ["src/a.js"], mergeBaseSha: "abc", budgetMs: 5000 }, {
      runGit: () => ({ ...OK, stdout: "--- a/src/a.js\n+++ b/src/a.js\n@@ -1,0 +2 @@\n+x" }),
      runEslint: () => ({ ...OK, stdout: report(message) }),
    }).verdict;
    assert.equal(lint({}), "fail");
    assert.equal(lint({ line: 0 }), "pass");
    assert.equal(lint({ line: 2 }), "fail");
  });
});

void test("addedLines reads one-line, multi-line and pure-deletion hunks per file", () => {
  const added = addedLines([
    "diff --git a/a.ts b/a.ts", "--- a/a.ts", "+++ b/a.ts", "@@ -1,0 +2 @@", "+x", "@@ -9,2 +11,0 @@", "-y", "-z",
    "diff --git a/b.ts b/b.ts", "--- /dev/null", "+++ b/b.ts", "@@ -0,0 +1,2 @@", "+const a = 1;", "+const b = 2;",
  ].join("\n"));
  assert.deepEqual([...added].map(([file, lines]) => [file, [...lines]]), [["a.ts", [2]], ["b.ts", [1, 2]]]);
});

void test("originFetchArgs refreshes only the remote-tracking ref, or fetches another ref as named", () => {
  assert.deepEqual(originFetchArgs("origin/feature/x"), ["fetch", "--no-tags", "origin", "+refs/heads/feature/x:refs/remotes/origin/feature/x"]);
  assert.deepEqual(originFetchArgs("deadbeef"), ["fetch", "--no-tags", "origin", "deadbeef"]);
});
