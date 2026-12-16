/**
 * How a changed file enters reach for the affected-test selector (repo-template#589). Pure: no file system, no git.
 *
 * Name pruning (a barrel passes on only the names it re-exports) is sound only when loading the change runs nothing
 * that could fail or act, before and after the change, and every name a barrel re-exports from it still links. So a
 * change is reached by names only when its base and current top level, and everything either loads, only declare
 * (purity.ts), and every re-exported name is still exported; otherwise it is reached by evaluation, through every
 * runtime load. Without a base reader the base cannot be shown side-effect free, so every change is evaluated.
 */
import { parseModuleEdges, resolveImportCandidates } from "./imports.ts";
import { loadsSideEffectFree, runtimeExportNames, topLevelSideEffectFree } from "./purity.ts";
import type { Dependent, Impact } from "./reach.ts";

export interface ChangeGraph {
  /** Code file path -> tracked files it loads at runtime. */
  readonly loads: ReadonlyMap<string, ReadonlySet<string>>;
  /** Code file path -> the runtime edges that resolve to it. */
  readonly dependents: ReadonlyMap<string, readonly Dependent[]>;
  readonly tracked: ReadonlySet<string>;
}

export interface ChangeSources {
  readonly readFile: (file: string) => string;
  /** A changed file's text in the base revision; undefined when it is new there. */
  readonly readBaseFile?: ((file: string) => string | undefined) | undefined;
  /** Whether a path is runtime code (a declaration file is not). */
  readonly isCode: (file: string) => boolean;
}

/** Reaches `file` by names or by evaluation; `known` memoizes each file's own side-effect freedom. */
export function reachChange(file: string, graph: ChangeGraph, sources: ChangeSources, impact: Impact, known: Map<string, boolean>): void {
  const fileFree = (next: string): boolean => {
    if (!sources.isCode(next)) return true;
    try {
      return topLevelSideEffectFree(sources.readFile(next));
    } catch {
      return false;
    }
  };
  const base = sources.readBaseFile === undefined ? null : sources.readBaseFile(file);
  const baseLoads = base ? parseModuleEdges(base).flatMap((edge) => resolveImportCandidates(file, edge.specifier)) : [];
  const baseFree = base === undefined || (base !== null && topLevelSideEffectFree(base)
    && baseLoads.every((loaded) => !graph.tracked.has(loaded) || loadsSideEffectFree(loaded, graph.loads, fileFree, known)));
  if (!baseFree || !loadsSideEffectFree(file, graph.loads, fileFree, known)) {
    impact.reachEvaluation(file, "changed", file);
    return;
  }
  impact.reachWhole(file, "changed", file);
  if (!sources.isCode(file)) return;
  const exported = runtimeExportNames(sources.readFile(file));
  for (const { importer, edge } of graph.dependents.get(file) ?? []) {
    if (edge.kind === "reexport" && edge.names.some(([, there]) => there !== "*" && exported?.has(there) !== true)) {
      impact.reachEvaluation(importer, "import", file);
    }
  }
}
