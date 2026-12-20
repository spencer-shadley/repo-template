/** Determines whether a changed module can affect any test that loads it. */
import { spawnSync } from "node:child_process";
import { loadsSideEffectFree, moduleLinkSignature, topLevelSideEffectFree } from "./purity.ts";
import type { Impact } from "./reach.ts";

interface ChangeSources {
  readonly readFile: (file: string) => string;
  readonly readBaseFile?: ((file: string) => string | undefined) | undefined;
  readonly isCode: (file: string) => boolean;
}

/** ES modules whose syntax Node compiles itself: TypeScript is type-stripped first. Others are never proven to compile. */
const COMPILED_MODULE = /\.(?:m?ts|m?js)$/;
const TYPESCRIPT_MODULE = /\.m?ts$/;

/** Reads `[source, typescript][]` from stdin and prints whether each compiles as an ES module (strip-only types). */
const COMPILE_SCRIPT = `
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { SourceTextModule } from "node:vm";
const compiles = JSON.parse(readFileSync(0, "utf8")).map(([source, typescript]) => {
  try {
    new SourceTextModule(typescript ? stripTypeScriptTypes(source) : source);
    return true;
  } catch {
    return false;
  }
});
process.stdout.write(JSON.stringify(compiles));
`;

/**
 * Whether Node compiles each module as it would load it. TypeScript's parse misses early errors that its binder or
 * checker report (duplicate declarations, `arguments`/`yield`/`await` bindings) and strip-only syntax that Node
 * refuses (parameter properties), so the runtime that loads the tests decides. One child process for every module;
 * any failure to ask counts as "does not compile", which only costs pruning.
 */
function compileAsModules(modules: readonly { file: string; source: string }[]): boolean[] {
  if (modules.length === 0) return [];
  const result = spawnSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "--eval", COMPILE_SCRIPT], {
    input: JSON.stringify(modules.map(({ file, source }) => [source, TYPESCRIPT_MODULE.test(file)])),
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  let compiles: unknown;
  try {
    compiles = result.status === 0 ? JSON.parse(result.stdout) : undefined;
  } catch {
    // Unreadable output proves nothing.
  }
  return Array.isArray(compiles) && compiles.length === modules.length ? compiles.map((value) => value === true) : modules.map(() => false);
}

export function createEvaluationCheck(sources: Pick<ChangeSources, "readFile" | "isCode">): (file: string) => boolean {
  const results = new Map<string, boolean>();
  return (file) => {
    const cached = results.get(file);
    if (cached !== undefined) return cached;
    let free = false;
    try {
      free = sources.isCode(file) && topLevelSideEffectFree(sources.readFile(file), file);
    } catch {
      // The selector cannot infer what an unreadable module evaluates.
    }
    results.set(file, free);
    return free;
  };
}

/** The base text of a change whose loading, at both revisions, only declares the same links and exports. */
function inertBase(file: string, loads: ReadonlyMap<string, ReadonlySet<string>>, sources: ChangeSources, fileFree: (file: string) => boolean): string | undefined {
  if (!sources.isCode(file) || !COMPILED_MODULE.test(file) || !fileFree(file)) return undefined;
  const base = sources.readBaseFile?.(file);
  if (base === undefined || !topLevelSideEffectFree(base, file)) return undefined;
  const before = moduleLinkSignature(base, file);
  // A link change may affect evaluation through any number of re-exports.
  if (before === undefined || before !== moduleLinkSignature(sources.readFile(file), file)) return undefined;
  return loadsSideEffectFree(file, loads, fileFree) ? base : undefined;
}

/**
 * Changes that can prune by name: loading them, at both revisions, only declares the same links and exports, and Node
 * compiles both texts. Every other change is reached by evaluation.
 */
export function prunableChanges(
  changedPaths: readonly string[], loads: ReadonlyMap<string, ReadonlySet<string>>, sources: ChangeSources, fileFree: (file: string) => boolean,
): Set<string> {
  const candidates: { file: string; base: string }[] = [];
  for (const file of changedPaths) {
    const base = inertBase(file, loads, sources, fileFree);
    if (base !== undefined) candidates.push({ file, base });
  }
  const compiles = compileAsModules(candidates.flatMap(({ file, base }) => [{ file, source: sources.readFile(file) }, { file, source: base }]));
  return new Set(candidates.filter((_, index) => compiles[2 * index] === true && compiles[2 * index + 1] === true).map(({ file }) => file));
}

export function reachChange(file: string, prunable: ReadonlySet<string>, impact: Impact): void {
  if (prunable.has(file)) impact.reachWhole(file, "changed", file);
  else impact.reachEvaluation(file, "changed", file);
}
