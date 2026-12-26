// @generated from child-process-windows-hide/scan.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
// Repo-wide guard: every child_process spawn in production source hides its console window (code#8785).
//
// Why: a fleet process with no console (Windmill runner, scheduled task, detached daemon) that starts a
// console-subsystem child without `windowsHide: true` allocates a fresh console, which Windows 11 hands to
// Windows Terminal as a visible window. Same rule as agent-orchestrator's child-process-windows-hide guard
// (agent-orchestrator#9992, #10003, #10008), kept dependency-free here so it needs no TypeScript compiler API.
//
// Rule: a call to spawn/spawnSync/exec/execSync/execFile/execFileSync/fork bound from child_process
// (static import, `require`, in-function `await import(...)`, a `child_process` namespace, or a
// `promisify(execFile)` alias) must pass an options object with `windowsHide: true`, spread options in
// (the caller owns the flag), or name an options value this file cannot see through (a parameter).
// A callback or argument list where the options belong is "no options". `// @fleet-allow-visible-window:
// <reason>` on the call line or the line above opts out for a window that is meant to be seen.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
const REPO = process.cwd();
const METHODS = "spawn|spawnSync|exec|execSync|execFile|execFileSync|fork";
const MODULE = `["'](?:node:)?child_process["']`;
const ALLOW = "@fleet-allow-visible-window";
const NON_PRODUCTION = /(^|\/)(tests?|tests-ts|fixtures?|__tests__|node_modules|dist|vendor)\/|\.(test|selfcheck|spec)\.[cm]?[jt]sx?$/;
/** Comments (and optionally string contents) blanked to spaces, offsets preserved, so brackets in either cannot mislead a scan. */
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
/** Index of the bracket matching the one at `open`, in the string-blanked copy; -1 when unbalanced. */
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
function topLevelArgs(shape, from, to) {
    const spans = [];
    let depth = 0;
    let start = from;
    for (let i = from; i < to; i++) {
        const c = shape.charAt(i);
        if ("([{".includes(c))
            depth++;
        else if (")]}".includes(c))
            depth--;
        else if (c === "," && depth === 0) {
            spans.push([start, i]);
            start = i + 1;
        }
    }
    if (shape.slice(start, to).trim())
        spans.push([start, to]);
    return spans;
}
/** An object literal that spreads another object in at its own top level (`{ ...opts }`), so the spread owner sets the flag. */
function spreadsOptions(literal) {
    if (!literal.startsWith("{"))
        return false;
    let depth = 0;
    let start = 1;
    for (let i = 0; i < literal.length; i++) {
        const c = literal.charAt(i);
        if ("([{".includes(c))
            depth++;
        else if (")]}".includes(c))
            depth--;
        if ((c === "," && depth === 1) || (depth === 0 && i > 0)) {
            if (literal.slice(start, i).trimStart().startsWith("..."))
                return true;
            start = i + 1;
        }
    }
    return false;
}
const group = (match, index) => match[index] ?? "";
function findUnhiddenSpawns(file, source) {
    if (!source.includes("child_process"))
        return [];
    const text = blank(source, true);
    const shape = blank(source, false);
    const flat = text.replaceAll(/\s+/g, " ");
    const bare = new Set();
    const spaces = new Set();
    const method = new RegExp(`^(${METHODS})$`);
    const bind = (list, sep) => {
        for (const part of list.split(",")) {
            const [orig = "", alias = ""] = part.trim().split(sep).map((s) => s.trim());
            if (method.test(orig))
                bare.add(alias || orig);
        }
    };
    for (const m of flat.matchAll(new RegExp(String.raw `import ?\{([^{}]*)\} ?from ?${MODULE}`, "g")))
        bind(group(m, 1), " as ");
    for (const m of flat.matchAll(new RegExp(String.raw `\{([^{}]*)\} ?= ?\(? ?(?:await )?(?:import|require) ?\( ?${MODULE}`, "g")))
        bind(group(m, 1), ":");
    for (const m of flat.matchAll(new RegExp(String.raw `import (?:\* as )?(\w+) from ?${MODULE}`, "g")))
        spaces.add(group(m, 1));
    for (const m of flat.matchAll(new RegExp(String.raw `(?:const|let|var) (\w+) ?= ?\(? ?(?:await )?(?:import|require) ?\( ?${MODULE}`, "g")))
        spaces.add(group(m, 1));
    for (const m of flat.matchAll(new RegExp(String.raw `(?:const|let|var) (\w+) ?= ?(?:\w+\.)?promisify ?\( ?(?:\w+\.)?(?:${METHODS}) ?\)`, "g")))
        bare.add(group(m, 1));
    for (const m of flat.matchAll(/\{([^{}]*)\} ?= ?(\w+) ?;/g))
        if (spaces.has(group(m, 2)))
            bind(group(m, 1), ":");
    const sites = [];
    const collect = (pattern, name) => {
        for (const m of text.matchAll(pattern)) {
            const at = m.index || 0;
            sites.push({ at, open: at + m[0].length - 1, name: name(m) });
        }
    };
    for (const name of bare)
        collect(new RegExp(String.raw `(?<![\w$.])(?<!function\s)${name.replaceAll("$", String.raw `\$`)}\s*\(`, "g"), () => name);
    for (const ns of spaces)
        collect(new RegExp(String.raw `(?<![\w$.])${ns}\.(${METHODS})\s*\(`, "g"), (m) => group(m, 1));
    collect(new RegExp(String.raw `(?:import|require)\(\s*${MODULE}\s*\)\)?\.(${METHODS})\s*\(`, "g"), (m) => group(m, 1));
    const lines = source.split("\n");
    const findings = [];
    for (const site of sites.toSorted((a, b) => a.at - b.at)) {
        const line = source.slice(0, site.at).split("\n").length;
        if ((lines.at(line - 1) ?? "").includes(ALLOW) || (lines.at(line - 2) ?? "").includes(ALLOW))
            continue;
        const close = balanced(shape, site.open, "()");
        if (close < 0)
            continue;
        const spans = topLevelArgs(shape, site.open + 1, close);
        const args = spans.map(([a, b]) => text.slice(a, b).trim());
        const callText = text.slice(site.open, close);
        const label = `${file}:${String(line)} ${site.name}`;
        if (/\bwindowsHide\s*:\s*false/.test(callText)) {
            findings.push(`${label}: windowsHide: false`);
            continue;
        }
        if (/\bwindowsHide\b|["']windowsHide["']/.test(callText) || spans.slice(1).some(([a, b]) => spreadsOptions(shape.slice(a, b).trim())))
            continue;
        const shell = site.name === "exec" || site.name === "execSync";
        const slot = args[shell ? 1 : 2];
        const named = [slot, shell ? undefined : args[1]].find((a) => a !== undefined && /^[A-Za-z_$][\w$]*$/.test(a) && !/(^|[a-z])(args|argv|arglist|argumentlist|cmdline)$/i.test(a));
        if (named !== undefined) {
            const declaration = new RegExp(String.raw `(?:const|let|var)\s+${named}\b[^=\n]*=\s*(?:\(\s*)?\{`).exec(text);
            if (!declaration)
                continue; // a parameter or import: the owner of the value decides
            const open = declaration.index + declaration[0].length - 1;
            if (text.slice(open, balanced(shape, open, "{}")).includes("windowsHide"))
                continue;
            findings.push(`${label}: named options \`${named}\`: options object lacks windowsHide: true`);
            continue;
        }
        findings.push(`${label}: ${slot?.startsWith("{") ? "options object lacks windowsHide: true" : "no options; pass { windowsHide: true }"}`);
    }
    return findings;
}
void test("findUnhiddenSpawns flags the shapes that leak a console window", () => {
    const src = [
        'import { execFileSync, spawn as sp, fork, execFile } from "node:child_process";',
        'import * as cp from "child_process";',
        'execFileSync("git", ["-C", r, "rev-parse"], { encoding: "utf8" });', // 3
        'sp("git", ["status"]);', // 4
        'cp.execSync("git status", { windowsHide: false });', // 5
        'execFileSync("git", ["status"], { windowsHide: true });',
        'execFileSync("git", ["status"], { ...opts });',
        'sp("git", opts);', // opaque options value: its owner decides
        'sp("code", ["."]); // @fleet-allow-visible-window: operator asked to open the editor',
        'const bare = { encoding: "utf8" };', // 10
        'const hidden = { encoding: "utf8", windowsHide: true };',
        'execFileSync("git", ["status"], bare);', // 12: a named literal without the flag
        'execFileSync("git", ["status"], hidden);',
        'execFile("git", ["status"], (err, out) => out);', // 14: a callback is not the options
        'execFile("git", ["status"], { windowsHide: true }, (err, out) => out);',
        'fork("worker.js", ["--x"]);', // 16
        'fork("worker.js", [], { windowsHide: true });',
        'const lazy = require("node:child_process"); lazy.spawn("git", ["status"]);', // 18
        'const { spawnSync: lazySync } = await import("node:child_process"); lazySync("git", ["status"]);', // 19
        'const run = promisify(execFile); await run("git", ["status"]);', // 20
        'async function inFn() { const { spawnSync: s2 } = await import("node:child_process"); s2("git", ["status"]); }', // 21
        'function inFn2() { const cp2 = require("child_process"); cp2.spawn("git", ["status"]); }', // 22
        'sp("git", ["status"], { "windowsHide": true });',
        '// sp("git") in a comment, and "sp(1)" in a string',
        'obj.fork("x");',
        'sp("git", ["x"], { env: { ...process.env } });', // 26: a nested spread is not the options
    ].join("\n");
    assert.deepEqual(findUnhiddenSpawns("x.ts", src), [
        "x.ts:3 execFileSync: options object lacks windowsHide: true",
        "x.ts:4 sp: no options; pass { windowsHide: true }",
        "x.ts:5 execSync: windowsHide: false",
        "x.ts:12 execFileSync: named options `bare`: options object lacks windowsHide: true",
        "x.ts:14 execFile: no options; pass { windowsHide: true }",
        "x.ts:16 fork: no options; pass { windowsHide: true }",
        "x.ts:18 spawn: no options; pass { windowsHide: true }",
        "x.ts:19 lazySync: no options; pass { windowsHide: true }",
        "x.ts:20 run: no options; pass { windowsHide: true }",
        "x.ts:21 s2: no options; pass { windowsHide: true }",
        "x.ts:22 spawn: no options; pass { windowsHide: true }",
        "x.ts:26 sp: options object lacks windowsHide: true",
    ]);
});
void test("every production child_process spawn sets windowsHide: true", () => {
    const files = execFileSync("git", ["-C", REPO, "ls-files", "-z", "--", "*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.tsx"], {
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
    }).split("\0").filter((file) => file && !NON_PRODUCTION.test(file) && !file.endsWith("child-process-windows-hide/scan.ts") && !file.endsWith("child-process-windows-hide/scan.mjs") && existsSync(join(REPO, file)));
    assert.ok(files.length > 3, `expected the repo's production source, found ${String(files.length)} files`);
    const findings = files.flatMap((file) => findUnhiddenSpawns(file, readFileSync(join(REPO, file), "utf8")));
    assert.deepEqual(findings, [], `unhidden child_process spawns (they open a Windows Terminal window from a console-less parent):\n${findings.join("\n")}`);
});
