// @generated from force-typescript6-for-eslint/index.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * Keep typescript-eslint and eslint-plugin-sonarjs on the TypeScript 6 JS API
 * while project builds use the native TypeScript 7 compiler. Remove when
 * typescript-eslint and sonarjs support TypeScript 7's compiler package directly.
 *
 * Survivor of the drifted copies in agent-review, model-gateway, model-router,
 * and cli-wrappers. Resolution covers typescript6, typescript-eslint's nested
 * compiler, pnpm's isolated store, and a hoisted sonarjs typescript@6.
 */
import Module, { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
const repoRoot = process.cwd();
function hasResolveFilename(value) {
    return typeof Reflect.get(value, "_resolveFilename") === "function";
}
function resolveTypescript6Package(fromDir) {
    try {
        const req = createRequire(path.join(fromDir, "package.json"));
        const pkgPath = req.resolve("typescript6/package.json");
        return path.dirname(pkgPath);
    }
    catch {
        return undefined;
    }
}
function searchPnpmDir(pnpmDir) {
    if (!existsSync(pnpmDir))
        return undefined;
    try {
        const entries = readdirSync(pnpmDir);
        const match = entries.find((entry) => entry.startsWith("typescript@6.") || entry.startsWith("@typescript+typescript6@6."));
        if (!match)
            return undefined;
        const candidate = path.join(pnpmDir, match, "node_modules", "typescript");
        return existsSync(candidate) ? candidate : undefined;
    }
    catch {
        return undefined;
    }
}
function resolveHoistedTypeScript6() {
    try {
        const requireFromRepo = createRequire(path.join(repoRoot, "package.json"));
        const requireFromSonar = createRequire(requireFromRepo.resolve("eslint-plugin-sonarjs"));
        const manifest = requireFromSonar.resolve("typescript/package.json");
        const parsed = JSON.parse(readFileSync(manifest, "utf8"));
        const version = typeof parsed === "object" && parsed !== null && "version" in parsed
            ? parsed.version
            : undefined;
        if (typeof version === "string" && version.startsWith("6.")) {
            return path.dirname(manifest);
        }
    }
    catch {
        return undefined;
    }
    return undefined;
}
function findTypeScript6Root() {
    const direct = resolveTypescript6Package(repoRoot);
    if (direct)
        return direct;
    try {
        const estree = createRequire(path.join(repoRoot, "node_modules", "@typescript-eslint", "typescript-estree", "package.json"));
        const pkgPath = estree.resolve("typescript/package.json");
        const parsed = JSON.parse(readFileSync(pkgPath, "utf8"));
        const version = typeof parsed === "object" && parsed !== null && "version" in parsed
            ? parsed.version
            : undefined;
        if (typeof version === "string" && /^6\./.test(version)) {
            return path.dirname(pkgPath);
        }
    }
    catch {
        // Continue to the isolated pnpm layout.
    }
    for (const root of [repoRoot, path.join(repoRoot, "node_modules")]) {
        const found = searchPnpmDir(path.join(root, "node_modules", ".pnpm"));
        if (found)
            return found;
    }
    const hoisted = resolveHoistedTypeScript6();
    if (hoisted)
        return hoisted;
    throw new Error("force-typescript6-for-eslint: unable to locate TypeScript 6 install");
}
if (!hasResolveFilename(Module)) {
    throw new Error("Node module loader does not expose _resolveFilename");
}
const ts6Root = findTypeScript6Root();
const ts6Main = path.join(ts6Root, "lib", "typescript.js");
const originalResolveFilename = Module._resolveFilename.bind(Module);
Module._resolveFilename = function resolveFilenamePatched(request, parent, isMain, options) {
    if (request === "typescript") {
        return ts6Main;
    }
    if (request.startsWith("typescript/")) {
        const subPath = request.slice("typescript/".length);
        if (subPath.endsWith(".js") || subPath.endsWith(".json")) {
            return path.join(ts6Root, subPath);
        }
        return path.join(ts6Root, `${subPath}.js`);
    }
    return originalResolveFilename(request, parent, isMain, options);
};
