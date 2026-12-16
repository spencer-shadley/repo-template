/** Determines whether a changed module can affect any test that loads it. */
import { loadsSideEffectFree, moduleLinkSignature, topLevelSideEffectFree } from "./purity.ts";
import type { Impact } from "./reach.ts";

interface ChangeSources {
  readonly readFile: (file: string) => string;
  readonly readBaseFile?: ((file: string) => string | undefined) | undefined;
  readonly isCode: (file: string) => boolean;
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

export function reachChange(
  file: string, loads: ReadonlyMap<string, ReadonlySet<string>>, sources: ChangeSources,
  impact: Impact, fileFree: (file: string) => boolean,
): void {
  if (sources.isCode(file) && fileFree(file)) {
    const base = sources.readBaseFile?.(file);
    if (base !== undefined && topLevelSideEffectFree(base, file)) {
      const before = moduleLinkSignature(base, file);
      // A link change may affect evaluation through any number of re-exports.
      if (before !== undefined && before === moduleLinkSignature(sources.readFile(file), file)
          && loadsSideEffectFree(file, loads, fileFree)) {
        impact.reachWhole(file, "changed", file);
        return;
      }
    }
  }
  impact.reachEvaluation(file, "changed", file);
}
