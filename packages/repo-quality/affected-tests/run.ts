/**
 * `fleet-test-affected`: run only the test files a change affects (repo-template#549, code#14238).
 *
 * Spencer, 6:38:34 PM PT, Nov 9 2026: "seems like wrong fix. fix is that the wrong test invocation was used. blank
 * node test is so super ultra insanely bad". A repository points `scripts.test` here with its full-suite globs as the
 * universe and keeps the whole suite one flag away (`--all`, or its own `test:all`). Selection is the shared pure
 * selector (select.ts); each selected file runs as its own `node --test <file>` child.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { globSync, readFileSync, realpathSync, statSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { createHermeticRoot, removeOwnedHermeticRoot, RUNNER_PREFIX } from "../hermetic-test-preload/lifetime.ts";
import { FLEET_TEST_AFFECTED_USAGE, parseAffectedArgs, toRunPath, UsageError, type AffectedRunOptions, type RunMap } from "./args.ts";
import { baseRerunFiles, selectionLine, stageLine } from "./gate.ts";
import { baseFileReader, collectChangedPaths, collectChangedScripts, defaultBaseRef, repoRootOf, workingTreeFiles } from "./git.ts";
import { normalizeRepoPath, selectAffectedTests, type AffectedSelection } from "./select.ts";

const PREFIX = "fleet-test-affected:";
const compareStrings = (left: string, right: string): number => left.localeCompare(right);

export interface PlannedFile {
  /** Path relative to the working directory, as handed to `node --test`. */
  readonly file: string;
  readonly reason: string;
}

/** Files the full-suite globs match, relative to `cwd`; `node_modules` is never searched. */
export function expandUniverse(patterns: readonly string[], cwd: string): { files: string[]; unmatched: string[] } {
  const files = new Set<string>();
  const unmatched: string[] = [];
  for (const pattern of patterns) {
    let matched = 0;
    for (const match of globSync(pattern, { cwd, exclude: (name: string) => path.basename(name) === "node_modules" })) {
      const relative = normalizeRepoPath(path.isAbsolute(match) ? path.relative(cwd, match) : match);
      if (statSync(path.join(cwd, relative), { throwIfNoEntry: false })?.isFile() !== true) continue;
      files.add(relative);
      matched += 1;
    }
    if (matched === 0) unmatched.push(pattern);
  }
  return { files: [...files].toSorted(compareStrings), unmatched };
}

/**
 * Selected tests and selfchecks that sit in the universe, as cwd-relative run paths. Selection paths are
 * repo-relative; `prefix` is the working directory relative to the repository root ("" at the root).
 */
export function planAffectedRun(selection: AffectedSelection, universe: readonly string[], prefix: string, runMap: RunMap | null): PlannedFile[] {
  const inUniverse = new Set(universe);
  const planned = new Map<string, string>();
  for (const selected of [...selection.tests, ...selection.selfchecks]) {
    if (prefix !== "" && !selected.startsWith(`${prefix}/`)) continue;
    const file = toRunPath(prefix === "" ? selected : selected.slice(prefix.length + 1), runMap);
    const reason = selection.reasons[selected];
    if (inUniverse.has(file) && !planned.has(file)) planned.set(file, reason ? `${reason.edge} from ${reason.from}` : "selected");
  }
  // Edited tests run first, so a run cut short has already measured them (code#17497).
  const rank = ({ reason }: PlannedFile): number => Number(!reason.startsWith("changed "));
  return [...planned].map(([file, reason]) => ({ file, reason }))
    .toSorted((left, right) => rank(left) - rank(right) || compareStrings(left.file, right.file));
}

interface FileResult {
  readonly file: string;
  readonly passed: boolean;
  readonly executed: boolean;
  readonly reason?: string;
}

function couldNotExecuteReason(timedOut: boolean, signal: NodeJS.Signals | null, error?: Error): string {
  if (timedOut) return "timeout";
  if (error) {
    const code = "code" in error && typeof error.code === "string" && error.code !== "" ? error.code : undefined;
    return code ? `spawn-error:${code}` : "spawn-error";
  }
  return signal ? `signal:${signal}` : "unterminated";
}

const TEMP_KEYS = new Set(["TEMP", "TMP", "TMPDIR"]);

/**
 * The environment each child runs in. NODE_TEST_CONTEXT marks a process as a child of a running `node --test`; a
 * child that inherits it skips its files and exits 0, so a run started from inside a test would pass vacuously.
 * Every temp key points at the child's own root, which is removed when the child ends, so a test that never removes
 * its `mkdtemp` directory leaves nothing in the shared temp directory, wherever the run was started (code#13858).
 * Case variants are replaced so Windows' `Temp` cannot shadow the root.
 */
function childEnv(tempRoot: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  for (const key of Object.keys(env)) if (TEMP_KEYS.has(key.toUpperCase())) delete env[key];
  for (const key of TEMP_KEYS) env[key] = tempRoot;
  return env;
}

/** Children still running, so an interrupt takes their process trees down with the runner. */
const liveChildren = new Set<ChildProcess>();

/**
 * Kills a child and everything it spawned. `node --test <file>` runs the file in a process of its own, so killing only
 * the direct child would leave a hung test running after its timeout. On POSIX each child leads its own process group.
 */
function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function runOne(file: string, options: AffectedRunOptions, cwd: string): Promise<FileResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    // An owner-marked root, so Workspace Lifecycle's temp janitor can tell a killed runner's root from a live one.
    const tempRoot = createHermeticRoot(tmpdir(), RUNNER_PREFIX);
    const hook = new URL("../fleet-sibling-resolve/register.mjs", import.meta.url);
    const child = spawn(process.execPath, ["--import", hook.href, ...options.nodeArgs, "--test", file], {
      cwd, env: childEnv(tempRoot), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
    });
    liveChildren.add(child);
    const output: Buffer[] = [];
    // The gate reads a file's test report up to its stage line, so stderr (a reporter's exit note) must not follow it.
    const errors: Buffer[] = options.gate ? [] : output;
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    let note = "";
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      note = ` timed out after ${String(options.timeoutSeconds)}s`;
      killTree(child);
    }, options.timeoutSeconds * 1000);
    const finish = (code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      liveChildren.delete(child);
      clearTimeout(timer);
      try {
        removeOwnedHermeticRoot(tempRoot);
      } catch {
        // A file a surviving grandchild still holds keeps the root, marked retained, for the temp janitor.
      }
      const durationMs = Date.now() - started;
      const executed = code !== null && !timedOut && error === undefined;
      const passed = executed && code === 0;
      const reason = executed ? undefined : couldNotExecuteReason(timedOut, signal, error);
      const seconds = (durationMs / 1000).toFixed(1);
      process.stdout.write(`\n${PREFIX} ${passed ? "PASS" : "FAIL"} ${file} (${seconds}s)${note}${error ? ` ${error.message}` : ""}\n`);
      if (errors !== output) process.stdout.write(Buffer.concat(errors));
      process.stdout.write(Buffer.concat(output));
      if (options.gate) {
        process.stdout.write(stageLine(file, passed, executed, {
          ...(reason ? { reason } : {}),
          durationMs,
          ...(timedOut ? { budgetSeconds: options.timeoutSeconds } : {}),
        }));
      }
      resolve({ file, passed, executed, ...(reason ? { reason } : {}) });
    };
    child.once("error", (error) => {
      finish(null, null, error);
    });
    child.once("close", (code, signal) => {
      finish(code, signal);
    });
  });
}

/** Files run at once: a quarter of the threads because hosts run several gates together, never under 4 or over the threads. */
export function testWidth(files: number, cpus: number = availableParallelism()): number {
  return Math.max(1, Math.min(files, cpus, Math.max(4, Math.floor(cpus / 4))));
}

/** Runs each file as its own `node --test` child, `testWidth` at once. */
export async function runTestFiles(files: readonly string[], options: AffectedRunOptions, cwd: string): Promise<FileResult[]> {
  const results: FileResult[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    const file = files[next];
    next += 1;
    if (file === undefined) return;
    results.push(await runOne(file, options, cwd));
    await worker();
  };
  // Detached children miss the terminal's Ctrl-C, so an interrupt kills their trees, then re-raises to end the runner.
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  const interrupt = (signal: NodeJS.Signals): void => {
    for (const child of liveChildren) killTree(child);
    for (const other of signals) process.off(other, interrupt);
    process.kill(process.pid, signal);
  };
  for (const signal of signals) process.once(signal, interrupt);
  try {
    await Promise.all(Array.from({ length: testWidth(files.length) }, worker));
  } finally {
    for (const signal of signals) process.off(signal, interrupt);
  }
  return results.toSorted((left, right) => compareStrings(left.file, right.file));
}

function summarize(results: readonly FileResult[], gate: boolean): number {
  const failed = results.filter((result) => result.executed && !result.passed).map((result) => result.file);
  const unexecuted = results.filter((result) => !result.executed);
  const passed = results.length - failed.length - unexecuted.length;
  const unexecutedSummary = unexecuted.length > 0 ? `, ${String(unexecuted.length)} could not execute` : "";
  process.stdout.write(`\n${PREFIX} ${String(passed)} passed, ${String(failed.length)} failed${unexecutedSummary} (${String(results.length)} file(s))\n`);
  for (const file of failed) process.stdout.write(`${PREFIX} failed: ${file}\n`);
  for (const result of unexecuted) process.stdout.write(`${PREFIX} could-not-execute: ${result.file}${result.reason ? ` (${result.reason})` : ""}\n`);
  // Only measured failures belong in the base-rerun selection; unexecuted files have no failure verdict to compare at the base commit.
  if (gate && failed.length > 0) process.stdout.write(selectionLine(failed));
  return failed.length === 0 && unexecuted.length === 0 ? 0 : 1;
}

function relativeTo(root: string, cwd: string): string {
  const relative = normalizeRepoPath(path.relative(realpathSync(root), realpathSync(cwd)));
  return relative === "" || relative === "." ? "" : relative;
}

function affectedPlan(options: AffectedRunOptions, universe: readonly string[], cwd: string): { plan: PlannedFile[]; changed: number; base: string } {
  const root = repoRootOf(cwd);
  const base = options.baseRef ?? defaultBaseRef(root);
  if (base === null) throw new UsageError("no origin/HEAD, origin/master, origin/main, master or main to diff against; pass --base <ref> or --all");
  const changedPaths = collectChangedPaths(root, base);
  const selection = selectAffectedTests({
    changedPaths,
    files: workingTreeFiles(root),
    readFile: (file) => readFileSync(path.join(root, file), "utf8"),
    readBaseFile: baseFileReader(root, base),
    changedScripts: collectChangedScripts(root, base, changedPaths),
  });
  return { plan: planAffectedRun(selection, universe, relativeTo(root, cwd), options.runMap), changed: changedPaths.length, base };
}

function filesPlan(files: readonly string[], cwd: string): PlannedFile[] {
  if (files.length === 0) throw new UsageError("--files needs at least one test file");
  // A directory would reach `node --test` as a pattern; only regular files run.
  const notFiles = files.filter((file) => statSync(path.resolve(cwd, file), { throwIfNoEntry: false })?.isFile() !== true);
  if (notFiles.length > 0) throw new UsageError(`--files names missing file(s) or non-file(s): ${notFiles.join(", ")}`);
  return files.map((file) => ({ file, reason: "--files" }));
}

function universeOf(options: AffectedRunOptions, cwd: string): string[] {
  if (options.patterns.length === 0) throw new UsageError("pass the full-suite test globs (the universe), or --files <file>...");
  const universe = expandUniverse(options.patterns, cwd);
  for (const pattern of universe.unmatched) process.stderr.write(`${PREFIX} WARNING: pattern matched no files: ${pattern}\n`);
  return universe.files;
}

async function execute(options: AffectedRunOptions, cwd: string): Promise<number> {
  let plan: PlannedFile[];
  const rerun = options.gate ? baseRerunFiles(process.env) : null;
  if (rerun !== null) {
    // At the base commit the diff is empty; run what failed at the tip, except files the change added.
    plan = rerun.filter((file) => statSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile() === true).map((file) => ({ file, reason: "failed at the tip" }));
    process.stdout.write(`${PREFIX} base rerun: ${String(plan.length)} of the tip's ${String(rerun.length)} failed file(s) exist here\n`);
  } else if (options.files === null) {
    const universe = universeOf(options, cwd);
    if (options.all) {
      plan = universe.map((file) => ({ file, reason: "--all" }));
      process.stdout.write(`${PREFIX} --all: running all ${String(plan.length)} file(s) the globs match\n`);
    } else {
      const affected = affectedPlan(options, universe, cwd);
      plan = affected.plan;
      if (plan.length === 0) {
        process.stdout.write(`${PREFIX} no affected tests for ${String(affected.changed)} changed path(s)\n`);
        return 0;
      }
      process.stdout.write(`${PREFIX} ${String(plan.length)} of ${String(universe.length)} test file(s) affected by ${String(affected.changed)} changed path(s) vs ${affected.base}\n`);
    }
  } else {
    plan = filesPlan(options.files, cwd);
  }
  for (const entry of plan) process.stdout.write(`  ${entry.file}  (${entry.reason})\n`);
  if (options.list) return 0;
  return summarize(await runTestFiles(plan.map((entry) => entry.file), options, cwd), options.gate && rerun === null);
}

/** CLI entry: 0 when every selected file passed (or none was affected), 1 when any failed, 2 on a usage or git error. */
export async function main(argv: readonly string[], cwd: string = process.cwd()): Promise<number> {
  try {
    const options = parseAffectedArgs(argv);
    if (options.help) {
      process.stdout.write(`${FLEET_TEST_AFFECTED_USAGE}\n`);
      return 0;
    }
    return await execute(options, cwd);
  } catch (error) {
    process.stderr.write(`${PREFIX} ${error instanceof Error ? error.message : String(error)}\n`);
    if (error instanceof UsageError) process.stderr.write(`${FLEET_TEST_AFFECTED_USAGE}\n`);
    return 2;
  }
}
