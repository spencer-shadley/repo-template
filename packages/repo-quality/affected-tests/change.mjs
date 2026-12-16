// @generated from affected-tests/change.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/** Determines whether a changed module can affect any test that loads it. */
import { loadsSideEffectFree, moduleLinkSignature, topLevelSideEffectFree } from "./purity.mjs";
export function createEvaluationCheck(sources) {
    const results = new Map();
    return (file) => {
        const cached = results.get(file);
        if (cached !== undefined)
            return cached;
        let free = false;
        try {
            free = sources.isCode(file) && topLevelSideEffectFree(sources.readFile(file), file);
        }
        catch {
            // The selector cannot infer what an unreadable module evaluates.
        }
        results.set(file, free);
        return free;
    };
}
export function reachChange(file, loads, sources, impact, fileFree) {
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
