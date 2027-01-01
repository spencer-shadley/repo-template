// @generated from raw-delete-guard/scan.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
// Repo-wide guard: production code never deletes a tree with a raw recursive remove (fleet doctrine: retired trees are
// set aside, not destroyed in place; workspace-lifecycle owns that transaction).
//
// Why: a recursive delete issued from a fleet process races open handles on Windows, follows junctions into
// unrelated data, and leaves no receipt. workspace-lifecycle's fast-delete.ts and setAsideRetiredTree are the one
// sanctioned path. The same shape of guard as child-process-windows-hide/scan.ts: dependency-free, scans source text.
//
// Banned in production source (tests, fixtures and generated test helpers are exempt):
//   - `rmSync(...)` whose options object literal sets `recursive: true`
//   - a `robocopy` line carrying `/MIR`
//   - a `Remove-Item` line carrying `-Recurse`
// Exempt: the sanctioned owner (a file named fast-delete.*, or a call inside a function named setAsideRetiredTree or
// fastDelete*), and any call whose line or the line above carries `@fleet-allow-raw-delete: <reason>`.
// Test teardown of a `mkdtempSync` directory is not a violation: test files are outside the production scan, and this
// guard never flags `mkdtempSync` itself.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
const REPO = process.cwd();
const ALLOW = "@fleet-allow-raw-delete";
const SANCTIONED_FILE = /(^|\/)fast-delete\.[cm]?[jt]sx?$/;
const SANCTIONED_FUNCTION = /^(setAsideRetiredTree|fastDelete\w*)$/;
const NON_PRODUCTION = /(^|\/)(tests?|tests-ts|fixtures?|__tests__|node_modules|dist|vendor)\/|\.(test|selfcheck|spec)\.[cm]?[jt]sx?$/;
/** Comments (and optionally string contents) blanked to spaces, offsets preserved. */
function blank(src, keepStrings) {
    let out = "";
    let i = 0;
    while (i < src.length) {
        const c = src.charAt(i);
        const n = src.charAt(i + 1);
        if (c === "/" && n === "/") {
            while (i < src.length && src.charAt(i) !== "\n") {
                out += " ";
                i++;
            }
        }
        else if (c === "/" && n === "*") {
            while (i < src.length && !(src.charAt(i) === "*" && src.charAt(i + 1) === "/")) {
                out += src.charAt(i) === "\n" ? "\n" : " ";
                i++;
            }
            out += "  ";
            i += 2;
        }
        else if (c === "'" || c === '"' || c === "`") {
            out += c;
            i++;
            while (i < src.length && src.charAt(i) !== c) {
                const d = src.charAt(i);
                if (d === "\\") {
                    out += keepStrings ? src.slice(i, i + 2) : "  ";
                    i += 2;
                }
                else if (d === "\n" && c !== "`") {
                    break;
                }
                else {
                    out += keepStrings || d === "\n" ? d : " ";
                    i++;
                }
            }
            if (src.charAt(i) === c) {
                out += c;
                i++;
            }
        }
        else {
            out += c;
            i++;
        }
    }
    return out;
}
/** Index of the bracket closing the one at `open` in the string-blanked copy; -1 when unbalanced. */
function balanced(shape, open, pair) {
    let depth = 0;
    for (let i = open; i < shape.length; i++) {
        if (shape.charAt(i) === pair.charAt(0))
            depth++;
        else if (shape.charAt(i) === pair.charAt(1)) {
            depth--;
            if (depth === 0)
                return i;
        }
    }
    return -1;
}
/** Names of the function declarations whose body contains `at`, innermost last. */
function enclosingFunctions(shape, at) {
    const names = [];
    for (const m of shape.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
        const brace = shape.indexOf("{", (m.index ?? 0) + m[0].length);
        if (brace < 0)
            continue;
        const close = balanced(shape, brace, "{}");
        if (close > at && (m.index ?? 0) < at)
            names.push({ name: m[1] ?? "", start: m.index ?? 0 });
    }
    for (const m of shape.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b[^{]*|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)\s*\{/g)) {
        const open = (m.index ?? 0) + m[0].length - 1;
        const close = balanced(shape, open, "{}");
        if (close > at && (m.index ?? 0) < at)
            names.push({ name: m[1] ?? "", start: m.index ?? 0 });
    }
    return names.sort((a, b) => a.start - b.start).map((n) => n.name);
}
/** Findings for one production source file: `file:line rule: reason`. */
export function findRawDeletes(file, source) {
    if (NON_PRODUCTION.test(file) || SANCTIONED_FILE.test(file))
        return [];
    const lines = source.split("\n");
    const text = blank(source, true);
    const shape = blank(source, false);
    const findings = [];
    const allowed = (line) => (lines.at(line - 1) ?? "").includes(ALLOW) || (lines.at(line - 2) ?? "").includes(ALLOW);
    const sanctioned = (at) => enclosingFunctions(shape, at).some((name) => SANCTIONED_FUNCTION.test(name));
    const lineOf = (at) => source.slice(0, at).split("\n").length;
    for (const m of shape.matchAll(/(?<![\w$])rmSync\s*\(/g)) {
        const at = m.index ?? 0;
        const open = at + m[0].length - 1;
        const close = balanced(shape, open, "()");
        if (close < 0 || !/\brecursive\s*:\s*true\b/.test(shape.slice(open, close)))
            continue;
        const line = lineOf(at);
        if (allowed(line) || sanctioned(at))
            continue;
        findings.push(`${file}:${String(line)} rmSync: recursive removal in production code; use workspace-lifecycle's setAsideRetiredTree`);
    }
    const lineRules = [
        { pattern: /\brobocopy\b.*\/MIR\b/i, reason: "robocopy /MIR mirrors and deletes; use workspace-lifecycle's setAsideRetiredTree" },
        { pattern: /\bRemove-Item\b.*-Recurse\b/i, reason: "Remove-Item -Recurse deletes a tree in place; use workspace-lifecycle's setAsideRetiredTree" },
    ];
    let offset = 0;
    for (const [index, row] of text.split("\n").entries()) {
        const line = index + 1;
        for (const rule of lineRules) {
            if (rule.pattern.test(row) && !allowed(line) && !sanctioned(offset)) {
                findings.push(`${file}:${String(line)} ${rule.pattern.source.slice(0, 12)}: ${rule.reason}`);
            }
        }
        offset += row.length + 1;
    }
    return findings;
}
void test("findRawDeletes catches the three banned shapes in production code", () => {
    const src = [
        'import { rmSync } from "node:fs";',
        'rmSync(dir, { recursive: true, force: true });', // 2
        'fs.rmSync(dir, { force: true, recursive: true });', // 3
        'rmSync(path, { force: true });', // no recursive: allowed
        'rmSync(path, opts);', // opaque options: its owner decides
        'const cmd = "robocopy src dst /MIR";', // 6
        'const ps = "Remove-Item -Path x -Recurse -Force";', // 7
        '// robocopy src dst /MIR in a comment is not code',
        'const ok = "robocopy src dst /E";',
    ].join("\n");
    assert.deepEqual(findRawDeletes("tools/x.ts", src).map((f) => f.split(" ")[0]), [
        "tools/x.ts:2",
        "tools/x.ts:3",
        "tools/x.ts:6",
        "tools/x.ts:7",
    ]);
});
void test("findRawDeletes honours the sanctioned owners and explicit allow annotations", () => {
    const recursive = 'rmSync(dir, { recursive: true, force: true });';
    assert.deepEqual(findRawDeletes("packages/workspace-lifecycle/fast-delete.ts", recursive), []);
    assert.deepEqual(findRawDeletes("src/fast-delete.mjs", recursive), []);
    const inOwner = ["function setAsideRetiredTree(dir: string) {", `  ${recursive}`, "}"].join("\n");
    assert.deepEqual(findRawDeletes("src/retire.ts", inOwner), []);
    const inOther = ["function cleanup(dir: string) {", `  ${recursive}`, "}"].join("\n");
    assert.equal(findRawDeletes("src/cleanup.ts", inOther).length, 1);
    const annotated = ["// @fleet-allow-raw-delete: owned mkdtemp root, torn down by this process", recursive].join("\n");
    assert.deepEqual(findRawDeletes("src/owned.ts", annotated), []);
    const annotatedPs = "// @fleet-allow-raw-delete: operator-requested scratch tree\nconst ps = \"Remove-Item x -Recurse\";";
    assert.deepEqual(findRawDeletes("src/ps.ts", annotatedPs), []);
});
void test("findRawDeletes exempts test teardown and never flags mkdtempSync", () => {
    const teardown = ['const dir = mkdtempSync(join(tmpdir(), "t-"));', 'rmSync(dir, { recursive: true, force: true });', 'const ps = "robocopy a b /MIR";'].join("\n");
    assert.deepEqual(findRawDeletes("packages/repo-quality/x/x.test.ts", teardown), []);
    assert.deepEqual(findRawDeletes("tests/helper.ts", teardown), []);
    assert.deepEqual(findRawDeletes("tests/fixtures/y.ts", teardown), []);
    assert.deepEqual(findRawDeletes("src/make.ts", 'const dir = mkdtempSync(join(tmpdir(), "t-"));'), []);
});
void test("every production source file is free of raw recursive deletes", () => {
    const files = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--", "*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.tsx"], {
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
    })
        .split("\0")
        .filter((file) => file && !NON_PRODUCTION.test(file) && !file.includes("raw-delete-guard/") && existsSync(join(REPO, file)));
    assert.ok(files.length > 3, `expected the repo's production source, found ${String(files.length)} files`);
    const findings = files.flatMap((file) => findRawDeletes(file, readFileSync(join(REPO, file), "utf8")));
    assert.deepEqual(findings, [], `raw recursive deletes in production code (annotate with ${ALLOW}: <reason> only if it is an owned temp root):\n${findings.join("\n")}`);
});
