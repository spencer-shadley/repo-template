// @generated from affected-tests/change.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * How a changed file enters reach for the affected-test selector (repo-template#589). Pure: no file system, no git.
 *
 * Name pruning (a barrel passes on only the names it re-exports) is sound only when loading the change runs nothing
 * that could fail or act, before and after the change, and every name a barrel re-exports from it still links. So a
 * change is reached by names only when its base and current top level, and everything either loads, only declare
 * (purity.ts), and every re-exported name is still exported; otherwise it is reached by evaluation, through every
 * runtime load. Without a base reader the base cannot be shown side-effect free, so every change is evaluated.
 */
import { parseModuleEdges, resolveImportCandidates } from "./imports.mjs";
import { loadsSideEffectFree, runtimeExportNames, topLevelSideEffectFree } from "./purity.mjs";
/** Reaches `file` by names or by evaluation; `known` memoizes each file's own side-effect freedom. */
export function reachChange(file, graph, sources, impact, known) {
    const fileFree = (next) => {
        if (!sources.isCode(next))
            return true;
        try {
            return topLevelSideEffectFree(sources.readFile(next));
        }
        catch {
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
    if (!sources.isCode(file))
        return;
    const exported = runtimeExportNames(sources.readFile(file));
    for (const { importer, edge } of graph.dependents.get(file) ?? []) {
        if (edge.kind === "reexport" && edge.names.some(([, there]) => there !== "*" && exported?.has(there) !== true)) {
            impact.reachEvaluation(importer, "import", file);
        }
    }
}
