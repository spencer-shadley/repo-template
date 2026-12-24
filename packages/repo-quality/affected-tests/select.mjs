// @generated from affected-tests/select.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * Deterministic affected-test selection (SSOT: drive:code/docs/guides/affected-tests.md).
 *
 * Moved from Code `tools/affected-tests/select.ts` (repo-template#549, code#14238) so every managed repo's
 * `fleet-test-affected` and Code's `pnpm test:affected` share one selector. Pure: inputs are the changed
 * paths, the file list, a file reader and optional extras. The one outside call asks Node whether candidate
 * changed modules compile (change.ts).
 *
 * A test file (`*.test.*`) or selfcheck (`*.selfcheck.*`) is affected when any of these edges
 * reaches it from a changed path:
 * - changed: the test or selfcheck itself changed;
 * - import: it loads the changed file at runtime, directly or through a chain of relative imports. Type-only
 *   syntax is no edge (imports.ts). Past the changed file the chain follows bindings (repo-template#589): a module
 *   that imports a name the change reaches, or hands on a namespace holding one, is reached as a whole, while a
 *   module that only re-exports (a barrel such as `export { a } from "./changed.ts"`) passes on just the names it
 *   re-exports, so importers of its other names stay out. That holds only when loading the changed file runs
 *   nothing: unless its top level and everything it loads are declarations (purity.ts), and Node compiles it at
 *   both revisions (change.ts), the change is reached by evaluation through every runtime load, re-exports
 *   included. Every direct importer of a changed file is reached;
 * - reference: it names a changed file, or a file reached as a whole, in source text (spawned scripts, fixture or
 *   contract reads). A written path names the tracked file it resolves to from the test's directory or any
 *   directory above it; one that resolves nowhere names a file whose path ends with it (or, when longer, ends
 *   with that file's whole path). A bare basename shared by more than one tracked file names only a top-level
 *   file, so `SKILL.md` alone selects nothing under `skills/`;
 * - fixture: the changed file sits under a `fixtures/` directory beside the test;
 * - script: a changed package.json script names the test or selfcheck (the only edge
 *   package.json has; tests name `package.json` as a generic fixture far too often to reference it);
 * - directory: its source names a tracked directory (two or more segments) that holds the changed file. A
 *   `join()` names the directory its quoted arguments spell, never a parent of it;
 * - literal: a code file names the changed code file as a quoted path (a dynamic `import(modulePath)` or a
 *   spawned-script constant); selects that file and its direct importers, not their whole closure. An empty
 *   `export type {} from "./x.ts"` loads nothing but marks the file as standing in for `x.ts`, so it is a literal too.
 */
import path from "node:path";
import { parseModuleEdges, resolveImportCandidates } from "./imports.mjs";
import { createEvaluationCheck, prunableChanges, reachChange } from "./change.mjs";
import { Impact } from "./reach.mjs";
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const SELFCHECK_FILE = /\.selfcheck\.[cm]?[jt]sx?$/;
const CODE_FILE = /\.[cm]?[jt]sx?$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
/** Path-like tokens in source text: a file name with an extension, optionally with directories. */
const PATH_TOKEN = /[\w@.\-/]*[\w-]\.(?:[cm]?[jt]sx?|jsonc?|md|ps1|psm1|sh|ya?ml|toml|txt|cjs)\b/g;
/** A quoted path to a code file, in code (comments stripped first). */
const CODE_PATH_LITERAL = /["']((?:\.{1,2}\/)?[\w@.\-]+(?:\/[\w@.\-]+)*\.[cm]?[jt]sx?)["']/g;
/** A quoted directory path with at least two segments. */
const DIRECTORY_LITERAL = /["']((?:\.{1,2}\/)*[\w@-]+(?:\/[\w@.-]+)+)\/?["']/g;
/** `path.join("a", "b")` / `resolve(...)` argument lists, whose quoted segments may spell a directory. */
const JOIN_CALL = /(?:join|resolve)\(([^()]*)\)/g;
/**
 * An empty type re-export: a thin caller's marker for the module it loads by a computed path (code#17722). Only one
 * plain path matches, so an `import()` inside template text is never swallowed.
 */
const EMPTY_TYPE_REEXPORT = /^[ \t]*export\s+type\s*\{\s*\}\s*from\s*["'](\.[\w@./-]+)["']/gm;
const compareStrings = (left, right) => left.localeCompare(right);
export function normalizeRepoPath(file) {
    return file.replaceAll("\\", "/").replace(/^\.\//, "");
}
export function isTestFile(file) {
    return TEST_FILE.test(file);
}
export function isSelfcheckFile(file) {
    return SELFCHECK_FILE.test(file);
}
function isRunnable(file) {
    return isTestFile(file) || isSelfcheckFile(file);
}
function addTo(map, key, value) {
    const set = map.get(key) ?? new Set();
    set.add(value);
    map.set(key, set);
}
function pushTo(map, key, value) {
    const list = map.get(key) ?? [];
    list.push(value);
    map.set(key, list);
}
/** Source without comments or import specifiers, so only runtime path values remain. */
function pathValueText(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1")
        .replace(/\b(?:from|import|require\()\s*\(?\s*["'][^"']*["']/g, "");
}
/** Candidate repo paths for a quoted literal: relative to the file, or repo-root-relative. */
function literalCandidates(file, literal) {
    const local = path.posix.normalize(path.posix.join(path.posix.dirname(file), literal));
    return literal.startsWith(".") ? [local] : [literal, local];
}
/** Runs of adjacent quoted arguments in each `join(...)`/`resolve(...)` call; a variable argument ends a run. */
function joinRuns(text) {
    const runs = [];
    for (const match of text.matchAll(JOIN_CALL)) {
        let offset = match.index + match[0].indexOf("(") + 1;
        const raws = match[1].split(",");
        // A trailing comma leaves an empty last argument.
        if (raws.length > 1 && raws.at(-1)?.trim() === "")
            raws.pop();
        const args = raws.map((raw) => {
            const start = offset;
            offset += raw.length + 1;
            return { value: /^\s*["']([\w@.\-/]+)["']\s*$/.exec(raw)?.[1], start, end: start + raw.length };
        });
        let run = [];
        const close = (last) => {
            const first = run[0];
            const final = run.at(-1);
            if (first && final)
                runs.push({ path: run.map((arg) => arg.value).join("/"), start: first.start, end: final.end, last });
            run = [];
        };
        for (const arg of args) {
            if (arg.value === undefined)
                close(false);
            else
                run.push(arg);
        }
        close(true);
    }
    return runs;
}
/**
 * Directories a source names: a quoted path, or the path a `join()` run spells. Leading segments may drop (a `..`, or
 * a base a variable already covers); trailing ones never do, so `join(root, "src", "lib", "gh-shim")` names
 * `src/lib/gh-shim`, not `src/lib` (repo-template#589).
 */
function directoryLiterals(code) {
    const found = new Set();
    for (const match of code.matchAll(DIRECTORY_LITERAL))
        found.add(match[1]);
    for (const run of joinRuns(code)) {
        const segments = run.path.split("/").filter(Boolean);
        for (let start = 0; start + 2 <= segments.length; start += 1)
            found.add(segments.slice(start).join("/"));
    }
    return found;
}
/**
 * Paths a runnable's source names. A `join()` whose trailing quoted arguments spell a file path names that whole
 * path, so `join(root, "src", "health", "x.ts")` names `src/health/x.ts`, not any `x.ts`.
 */
function pathTokensOf(runnable, source) {
    const written = [];
    const spans = [];
    for (const run of joinRuns(source)) {
        if (!run.last || !run.path.includes("/"))
            continue;
        const whole = new RegExp(PATH_TOKEN.source).exec(run.path);
        if (whole?.index !== 0 || whole[0].length !== run.path.length)
            continue;
        written.push(run.path);
        spans.push(run);
    }
    for (const match of source.matchAll(PATH_TOKEN)) {
        if (spans.every((span) => match.index < span.start || match.index >= span.end))
            written.push(match[0]);
    }
    return written.map((token) => {
        const normalized = normalizeRepoPath(token);
        return { runnable, written: normalized, path: normalized.replace(/^(?:\.{0,2}\/)+/, "") };
    });
}
/** Tracked paths a token may mean: relative to the runnable when written so, else under its directory or any above. */
function tokenCandidates(token) {
    const candidates = [];
    const dir = path.posix.dirname(token.runnable);
    if (token.written.startsWith(".")) {
        const local = path.posix.normalize(path.posix.join(dir, token.written));
        if (!local.startsWith("../"))
            candidates.push(local);
    }
    for (let ancestor = dir;; ancestor = path.posix.dirname(ancestor)) {
        candidates.push(ancestor === "." ? token.path : `${ancestor}/${token.path}`);
        if (ancestor === "." || ancestor === "/")
            break;
    }
    return candidates;
}
/** Whether `token` names `file`, whose basename it ends with. */
function tokenNames(graph, token, file) {
    const candidates = tokenCandidates(token);
    if (candidates.includes(file))
        return true;
    // A path that resolves to another tracked file means that file.
    if (candidates.some((candidate) => graph.tracked.has(candidate)))
        return false;
    const tokenParts = token.path.split("/");
    const fileParts = file.split("/");
    if (tokenParts.length === 1)
        return (graph.basenameCounts.get(token.path) ?? 0) <= 1 || fileParts.length === 1;
    if (tokenParts.length <= fileParts.length)
        return fileParts.slice(-tokenParts.length).join("/") === token.path;
    return fileParts.length > 1 && tokenParts.slice(-fileParts.length).join("/") === file;
}
function buildGraph(files, readFile) {
    const importers = new Map();
    const literalNamers = new Map();
    const directoryNamers = new Map();
    const tracked = new Set(files);
    const directories = new Set();
    for (const file of files) {
        const parts = file.split("/");
        for (let end = 2; end < parts.length; end += 1)
            directories.add(parts.slice(0, end).join("/"));
    }
    const dependents = new Map();
    const loads = new Map();
    const pathTokens = new Map();
    const basenameCounts = new Map();
    for (const file of files) {
        const base = path.posix.basename(file);
        basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
    }
    for (const file of files) {
        if (!CODE_FILE.test(file) || DECLARATION_FILE.test(file))
            continue;
        let source;
        try {
            source = readFile(file);
        }
        catch {
            continue;
        }
        for (const edge of parseModuleEdges(source)) {
            for (const candidate of resolveImportCandidates(file, edge.specifier)) {
                addTo(importers, candidate, file);
                pushTo(dependents, candidate, { importer: file, edge });
                if (tracked.has(candidate))
                    addTo(loads, file, candidate);
            }
        }
        for (const [, specifier = ""] of source.matchAll(EMPTY_TYPE_REEXPORT)) {
            for (const candidate of resolveImportCandidates(file, specifier))
                addTo(literalNamers, candidate, file);
        }
        const code = pathValueText(source);
        for (const match of code.matchAll(CODE_PATH_LITERAL)) {
            for (const candidate of literalCandidates(file, match[1])) {
                if (candidate !== file && tracked.has(candidate))
                    addTo(literalNamers, candidate, file);
            }
        }
        if (!isRunnable(file))
            continue;
        for (const literal of directoryLiterals(code)) {
            for (const candidate of literalCandidates(file, literal.replace(/\/+$/, ""))) {
                if (directories.has(candidate))
                    addTo(directoryNamers, candidate, file);
            }
        }
        for (const token of pathTokensOf(file, source))
            pushTo(pathTokens, path.posix.basename(token.path), token);
    }
    return { importers, dependents, loads, literalNamers, directoryNamers, pathTokens, tracked, basenameCounts };
}
/** Runnable files whose text names `file` (see tokenNames). */
function referencesTo(graph, file) {
    const found = new Set();
    for (const token of graph.pathTokens.get(path.posix.basename(file)) ?? []) {
        if (!found.has(token.runnable) && tokenNames(graph, token, file))
            found.add(token.runnable);
    }
    return found;
}
/** Runnable files directly beside the `fixtures/` directory that holds `file`. */
function fixtureOwners(file, runnable) {
    const parts = file.split("/");
    const index = parts.lastIndexOf("fixtures");
    if (index < 0)
        return [];
    const owner = parts.slice(0, index).join("/");
    return runnable.filter((candidate) => path.posix.dirname(candidate) === (owner || "."));
}
/** Test and selfcheck paths named in changed package.json script text. */
function scriptTargets(changedScripts, runnable) {
    const found = new Set();
    for (const text of changedScripts) {
        for (const match of text.matchAll(PATH_TOKEN)) {
            const token = normalizeRepoPath(match[0]);
            if (runnable.has(token))
                found.add(token);
        }
    }
    return [...found];
}
export function selectAffectedTests(input) {
    const files = [...new Set(input.files.map(normalizeRepoPath))];
    const changedPaths = [...new Set(input.changedPaths.map(normalizeRepoPath))].toSorted(compareStrings);
    const runnable = files.filter(isRunnable);
    const runnableSet = new Set(runnable);
    const graph = buildGraph(files, input.readFile);
    const reasons = new Map();
    const select = (file, edge, from) => {
        if (runnableSet.has(file) && !reasons.has(file))
            reasons.set(file, { edge, from });
    };
    // Every changed file and what it reaches through runtime imports: each one is a source the tests may exercise.
    const sources = {
        readFile: input.readFile,
        readBaseFile: input.readBaseFile,
        isCode: (file) => CODE_FILE.test(file) && !DECLARATION_FILE.test(file),
    };
    const sideEffectFree = createEvaluationCheck(sources);
    const impact = new Impact(graph.dependents, select, sideEffectFree);
    const prunable = prunableChanges(changedPaths, graph.loads, sources, sideEffectFree);
    for (const file of changedPaths) {
        reachChange(file, prunable, impact);
        for (const owner of fixtureOwners(file, runnable))
            select(owner, "fixture", file);
    }
    impact.settle();
    for (const file of changedPaths) {
        const parts = file.split("/");
        for (let end = 2; end < parts.length; end += 1) {
            for (const namer of graph.directoryNamers.get(parts.slice(0, end).join("/")) ?? [])
                select(namer, "directory", file);
        }
    }
    // A module reached only in part (a barrel) runs no changed code of its own: naming it runs or reads nothing changed.
    for (const [file, origin] of impact.reached(true)) {
        // package.json is read by many tests as a generic fixture name; its changes select by script edge.
        if (file === "package.json")
            continue;
        for (const referrer of referencesTo(graph, file)) {
            if (referrer === file)
                continue;
            select(referrer, "reference", origin === file ? file : `${file} (via ${origin})`);
        }
    }
    // A file that names a reached code file as a path loads it (`import(modulePath)`); select it and its direct importers only.
    for (const [file, origin] of impact.reached(false)) {
        for (const namer of graph.literalNamers.get(file) ?? []) {
            select(namer, "literal", origin);
            for (const importer of graph.importers.get(namer) ?? [])
                select(importer, "literal", `${namer} (via ${origin})`);
        }
    }
    for (const target of scriptTargets(input.changedScripts ?? [], runnableSet))
        select(target, "script", "package.json");
    const selected = [...reasons.keys()].toSorted(compareStrings);
    return {
        tests: selected.filter(isTestFile),
        selfchecks: selected.filter((file) => !isTestFile(file)),
        reasons: Object.fromEntries([...reasons].toSorted(([left], [right]) => compareStrings(left, right))),
        changedPaths,
    };
}
/** Script command text that is new or different in `current` relative to `base`. */
export function changedScriptText(base, current) {
    const scripts = (value) => {
        if (value === null || typeof value !== "object")
            return {};
        const field = value["scripts"];
        return field !== null && typeof field === "object" ? field : {};
    };
    const before = scripts(base);
    return Object.entries(scripts(current))
        .filter(([name, text]) => typeof text === "string" && before[name] !== text)
        .map(([, text]) => text);
}
