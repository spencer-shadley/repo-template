// @generated from fleet-sibling-resolve/child.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
/** Forward only the sibling preload. Replaying execArgv wholesale can re-run an eval or debugger. */
export function siblingImportArgs() {
    for (const [index, arg] of process.execArgv.entries()) {
        if (arg !== "--import" && !arg.startsWith("--import="))
            continue;
        const target = arg === "--import" ? process.execArgv[index + 1] : arg.slice("--import=".length);
        if (target && /(?:^|[\\/])fleet-sibling-resolve(?:[\\/]register)?\.mjs$/.test(target)) {
            // The child may run from another directory. Keep the caller's checkout and package specifiers.
            const preload = isAbsolute(target) || target.startsWith(".") ? pathToFileURL(target).href : target;
            return ["--import", preload];
        }
    }
    return [];
}
