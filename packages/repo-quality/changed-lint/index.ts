/**
 * `fleet-lint-changed [--base <ref>] <changed path>...`: ESLint on the changed files only.
 *
 * Moved from Code `tools/bootstrap/land-gate/changed-source-eslint.ts` (spencer-shadley/code#17397, code#7116) because
 * Code and Fleet Host Runtime both gate on it. Only errors on lines the change added fail; errors on other lines are
 * counted and ignored. A diff it cannot read exits 2 or 124, never 0 and never as a lint finding.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { siblingImportArgs } from "../fleet-sibling-resolve/child.ts";

const PREFIX = "changed-source-eslint:";
const LINTABLE = /\.[cm]?[jt]sx?$/i;
const BUDGET_MS = 240_000;
const FETCH_BUDGET_MS = 60_000;
/** Findings printed in full; the rest are counted. */
const SHOWN = 20;
/** Git variables that would point a child at another checkout than its cwd. */
const GIT_LOCATION = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"]);

export interface ChangedLintVerdict {
  readonly verdict: "pass" | "fail" | "could-not-execute";
  /** 0 pass, 1 new lint errors or a broken ESLint run, 2 no usable diff, 124 out of time. */
  readonly exitCode: number;
  readonly detail: string;
}

export interface ChangedLintInput {
  readonly repoRoot: string;
  readonly changedPaths: readonly string[];
  /** The commit added lines are measured from. */
  readonly mergeBaseSha: string | undefined;
  readonly budgetMs: number;
}

export interface CommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

type Run = (repoRoot: string, args: readonly string[], timeoutMs: number) => CommandResult;

export interface ChangedLintDeps {
  readonly runGit?: Run;
  /** Runs ESLint on the files and returns its JSON report; `ok` means it ran, not that it found nothing. */
  readonly runEslint?: Run;
}

interface Finding {
  readonly file: string;
  /** Null when ESLint names no line. Some rules report the whole file as line 0, which no change adds. */
  readonly line: number | null;
  readonly text: string;
}

const normalizePath = (file: string): string => file.replaceAll("\\", "/").replace(/^\.\//, "");

function spawnText(command: string, args: readonly string[], cwd: string, timeout: number): CommandResult & { status: number | null } {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !GIT_LOCATION.has(key)));
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  const timedOut = result.error !== undefined && "code" in result.error && result.error.code === "ETIMEDOUT";
  // A command that never started has no streams, whatever the types say.
  const stdout = (result.stdout as string | null) ?? "";
  const stderr = (result.stderr as string | null) ?? "";
  return { ok: result.error === undefined, status: result.status, stdout, stderr: stderr || (result.error?.message ?? ""), timedOut };
}

const defaultGit: Run = (repoRoot, args, timeoutMs) => {
  const result = spawnText("git", args, repoRoot, timeoutMs);
  return { ...result, ok: result.ok && result.status === 0 };
};

const defaultEslint: Run = (repoRoot, files, timeoutMs) => {
  const local = path.join(repoRoot, "node_modules", "eslint", "bin", "eslint.js");
  let entry = local;
  // Run from a sibling checkout (code#18402), a consumer without its own ESLint uses the kit's.
  if (!existsSync(local) && !import.meta.url.includes("/node_modules/")) {
    entry = path.join(path.dirname(createRequire(import.meta.url).resolve("eslint/package.json")), "bin", "eslint.js");
  }
  if (!existsSync(entry)) return { ok: false, stdout: "", stderr: `eslint is not installed at ${entry}`, timedOut: false };
  // Match consumers that build with TS7 while ESLint needs the TS6 compiler API.
  const preload = siblingImportArgs();
  if (existsSync(path.join(repoRoot, "node_modules", "typescript6"))) {
    preload.push("--import", new URL("../force-typescript6-for-eslint.mjs", import.meta.url).href);
  }
  return spawnText(process.execPath, [...preload, entry, "-f", "json", "--no-error-on-unmatched-pattern", ...files], repoRoot, timeoutMs);
};

const failed = (detail: string): ChangedLintVerdict => ({ verdict: "fail", exitCode: 1, detail: `${PREFIX} ${detail}` });

const unable = (detail: string): ChangedLintVerdict => ({ verdict: "could-not-execute", exitCode: 2, detail: `${PREFIX} UNABLE: ${detail}` });

const outOfTime = (budgetMs: number): ChangedLintVerdict =>
  ({ verdict: "could-not-execute", exitCode: 124, detail: `${PREFIX} no verdict within ${String(Math.ceil(budgetMs / 1000))}s` });

/** Changed source files that still exist, sorted; deleted files and other types have nothing to lint. */
function lintablePaths(repoRoot: string, changedPaths: readonly string[]): string[] {
  return [...new Set(changedPaths.map(normalizePath))]
    .filter((file) => LINTABLE.test(file) && existsSync(path.join(repoRoot, file)))
    .toSorted((left, right) => left.localeCompare(right));
}

/** Added line numbers in `git diff -U0` text, by the path after the change. */
export function addedLines(diff: string): Map<string, Set<number>> {
  const added = new Map<string, Set<number>>();
  let lines = new Set<number>();
  let previous = "";
  for (const line of diff.split(/\r?\n/)) {
    // Git ends a name holding a space with a tab, and quotes a name holding a quote or a backslash.
    const [, quote, name] = (previous.startsWith("--- ") && /^\+\+\+ ("?)b\/(.+?)\1\t?$/.exec(line)) || [];
    previous = line;
    if (name !== undefined) {
      lines = new Set();
      added.set(quote ? name.replaceAll(/\\(.)/g, "$1") : name, lines);
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk) continue;
    const start = Number(hunk[1]);
    for (let offset = 0; offset < Number(hunk[2] ?? 1); offset += 1) lines.add(start + offset);
  }
  return added;
}

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {});

/** One ESLint message as a finding; none for a warning. */
function toFinding(file: string, { severity, line, ruleId, message }: Record<string, unknown>): Finding[] {
  if (severity !== 2) return [];
  return [{ file, line: typeof line === "number" ? line : null, text: `${typeof ruleId === "string" ? ruleId : "parse-error"} ${String(message)}` }];
}

/** The errors in an ESLint JSON report; null when the text is not one. */
function eslintErrors(repoRoot: string, stdout: string): Finding[] | null {
  let report: unknown;
  try {
    report = JSON.parse(stdout.slice(stdout.indexOf("["), stdout.lastIndexOf("]") + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(report)) return null;
  const findings: Finding[] = [];
  for (const { filePath, messages } of report.map(record)) {
    if (typeof filePath !== "string" || !Array.isArray(messages)) return null;
    const file = normalizePath(path.relative(repoRoot, path.resolve(repoRoot, filePath)));
    findings.push(...messages.flatMap((message) => toFinding(file, record(message))));
  }
  return findings;
}

/** Fails on the errors that `isNew` puts on the change, and counts the rest. */
function judge(errors: readonly Finding[], isNew: (finding: Finding) => boolean, fileCount: number): ChangedLintVerdict {
  const introduced = errors.filter(isNew);
  const old = errors.length - introduced.length;
  if (introduced.length === 0) {
    const ignored = old > 0 ? `; ${String(old)} pre-existing error(s) on unchanged lines ignored` : "";
    return { verdict: "pass", exitCode: 0, detail: `${PREFIX} 0 new errors in ${String(fileCount)} changed file(s)${ignored}` };
  }
  const shown = introduced.slice(0, SHOWN).map(({ file, line, text }) => `  ${file}:${String(line ?? 0)} ${text}`);
  if (introduced.length > SHOWN) shown.push(`  … ${String(introduced.length - SHOWN)} more`);
  return failed([`${String(introduced.length)} new error(s) on added lines`, ...shown].join("\n"));
}

/** Lints the changed files that exist and fails when the change adds an error. */
export function lintChangedFiles(input: ChangedLintInput, deps: ChangedLintDeps = {}): ChangedLintVerdict {
  const { repoRoot, budgetMs } = input;
  const files = lintablePaths(repoRoot, input.changedPaths);
  if (files.length === 0) return { verdict: "pass", exitCode: 0, detail: `${PREFIX} no changed lintable source files` };
  if (!input.mergeBaseSha) return unable("merge-base unavailable, so added lines cannot be told from old ones (not a lint finding); fetch the base or pass --base <ref>");
  const runGit = deps.runGit ?? defaultGit;
  const untracked = runGit(repoRoot, ["ls-files", "-z", "--others", "--", ...files], budgetMs);
  const diff = untracked.ok
    ? runGit(repoRoot, ["-c", "core.quotePath=false", "diff", "-U0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", input.mergeBaseSha, "--", ...files], budgetMs)
    : untracked;
  if (diff.timedOut) return outOfTime(budgetMs);
  if (!diff.ok) return failed(`git could not read the change (${diff.stderr.trim() || "no output"})`);
  const eslint = (deps.runEslint ?? defaultEslint)(repoRoot, files, budgetMs);
  if (eslint.timedOut) return outOfTime(budgetMs);
  const errors = eslint.ok ? eslintErrors(repoRoot, eslint.stdout) : null;
  if (errors === null) return failed(`ESLint returned no report (${eslint.stderr.trim() || "no output"})`);

  const added = addedLines(diff.stdout);
  const newFiles = new Set(untracked.stdout.split("\0").filter(Boolean));
  // An error without a line (a config failure) belongs to the change when the change added lines to the file.
  return judge(errors, ({ file, line }) => {
    const lines = added.get(file) ?? new Set();
    return newFiles.has(file) || (line === null ? lines.size > 0 : lines.has(line));
  }, files.length);
}

/**
 * `git fetch` arguments that refresh `base` without touching the working tree or a local branch: `origin/<branch>`
 * updates only its remote-tracking ref, and any other ref or commit is fetched as named.
 */
export function originFetchArgs(base: string): string[] {
  const branch = /^(?:refs\/remotes\/)?origin\/(.+)$/.exec(base)?.[1];
  return ["fetch", "--no-tags", "origin", branch === undefined ? base : `+refs/heads/${branch}:refs/remotes/origin/${branch}`];
}

/** The command line: positional arguments are the changed paths; `--base` defaults to `origin/master`. */
export function runChangedLint(argv: readonly string[], repoRoot: string, deps: ChangedLintDeps = {}): ChangedLintVerdict {
  const flag = argv.indexOf("--base");
  const base = flag === -1 ? "origin/master" : argv[flag + 1];
  if (!base) return unable("--base needs a ref");
  const changedPaths = flag === -1 ? argv : argv.toSpliced(flag, 2);
  if (changedPaths.length === 0) return unable("no changed paths were passed, so there is nothing to select (not a lint finding)");
  const input = { repoRoot, changedPaths, mergeBaseSha: undefined, budgetMs: BUDGET_MS };
  if (lintablePaths(repoRoot, changedPaths).length === 0) return lintChangedFiles(input, deps);
  const runGit = deps.runGit ?? defaultGit;
  const mergeBase = (): string | undefined => {
    const result = runGit(repoRoot, ["merge-base", "HEAD", base], BUDGET_MS);
    return result.ok ? result.stdout.trim() : undefined;
  };
  let mergeBaseSha = mergeBase();
  if (mergeBaseSha === undefined) {
    // A stale clone or a detached worktree may lack the base: one bounded fetch, one retry.
    runGit(repoRoot, originFetchArgs(base), FETCH_BUDGET_MS);
    mergeBaseSha = mergeBase();
  }
  return lintChangedFiles({ ...input, mergeBaseSha }, deps);
}
