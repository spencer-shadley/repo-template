// @generated from affected-tests/purity.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * Whether evaluating a module's own top level does nothing but define bindings (repo-template#589).
 *
 * Loading a module runs its top level for every importer, whatever names they import, so a change to a module whose
 * top level does work (a call, `new`, `await`, a `throw`, an assignment, a bare `import "./x"`) can change or break
 * every test that loads it. Only a top level made of declarations is side-effect free: imports and re-exports,
 * functions, types, classes without decorators or static code, and constants whose initializers call nothing.
 * Anything this scanner does not recognize counts as a side effect. Pure: no file system.
 */
const REGEX_AFTER = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))\s*$/u;
const CONTINUATION = /^[\s})\].,?:|&+\-*/=<>]/u;
const CALL = /(?:[\w$)\]>]\s*\(|[\w$)\]]\s*`|\bnew\b|\bawait\b|\byield\b|\bdelete\b|\+\+|--)/u;
const DECLARATION = /^(?:declare\b|interface\b|type\s*(?:[\w$]+\s*[<=]|\{|\*))/u;
const BINDING = /^(?:const|let|var)\s/u;
const ARROW = /^(?:async\s*)?(?:\(\)|[\w$]+)\s*(?::[^=]*?)?=>([^]*)$/u;
/** A name read at load (not a member, digit suffix or regex flag); reading one can throw (TDZ, undefined base). */
const NAME_READ = /(?<![\w$./])(?!\$\{)[A-Za-z_$][\w$]*/gu;
const LITERAL_WORDS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity", "as", "const", "satisfies"]);
const STATIC_CODE = /\bstatic\s*\{|@|\bstatic\s+(?:readonly\s+)?[\w$#]+\s*(?::[^=;\n]+)?=([^;\n]*)/gu;
/** Opening bracket -> closing bracket. */
const PAIRS = { "(": ")", "[": "]", "{": "}" };
/** The index after a quoted string or regex literal starting at `start` (closer `quote`), stopping at a newline. */
function skipQuoted(source, start, quote) {
    let inClass = false;
    for (let index = start + 1; index < source.length; index += 1) {
        const char = source[index];
        if (char === "\\")
            index += 1;
        else if (char === "\n")
            return index;
        else if (quote === "/" && (char === "[" || char === "]"))
            inClass = char === "[";
        else if (char === quote && !inClass)
            return index + 1;
    }
    return source.length;
}
/** Skips template text; true at its closing backtick or an opening `${`, false when it never closes. */
function templateText(scan) {
    for (; scan.index < scan.source.length; scan.index += 1) {
        const char = scan.source[scan.index];
        if (char === "\\") {
            scan.index += 1;
        }
        else if (char === "`") {
            scan.index += 1;
            scan.out += "`";
            return true;
        }
        else if (char === "$" && scan.source[scan.index + 1] === "{") {
            scan.index += 2;
            scan.out += "${";
            scan.substitutions.push(scan.depth);
            scan.depth += 1;
            return true;
        }
    }
    return false;
}
/** Skips a comment; false when a block comment never closes. */
function comment(scan, block) {
    const end = scan.source.indexOf(block ? "*/" : "\n", scan.index + 2);
    if (end < 0) {
        scan.index = scan.source.length;
        return !block;
    }
    scan.index = block ? end + 2 : end;
    if (block)
        scan.out += " ";
    return true;
}
/** One step of the skeleton scan; false when the source is malformed. */
function step(scan) {
    const char = scan.source[scan.index] ?? "", next = scan.source[scan.index + 1];
    if (char === "/" && (next === "/" || next === "*"))
        return comment(scan, next === "*");
    if (char === "'" || char === "\"" || (char === "/" && REGEX_AFTER.test(scan.out.slice(-24)))) {
        scan.out += char === "/" ? "/0/" : "\"\"";
        scan.index = skipQuoted(scan.source, scan.index, char);
        return true;
    }
    scan.index += 1;
    if (char === "`") {
        scan.out += "`";
        return templateText(scan);
    }
    if (char === "}" && scan.substitutions.at(-1) === scan.depth - 1) {
        scan.substitutions.pop();
        scan.depth -= 1;
        scan.out += "}";
        return templateText(scan);
    }
    if (char === "{")
        scan.depth += 1;
    else if (char === "}")
        scan.depth -= 1;
    scan.out += char;
    return true;
}
/**
 * The source with comments removed and string, template-text and regex contents blanked, so brackets and keywords
 * seen are code. Template substitutions stay code. Undefined when a comment or template never closes.
 */
function codeSkeleton(source) {
    const start = source.startsWith("#!") ? source.indexOf("\n") : 0;
    if (start < 0)
        return "";
    const scan = { source, index: start, out: "", depth: 0, substitutions: [] };
    while (scan.index < source.length) {
        if (!step(scan))
            return undefined;
    }
    return scan.substitutions.length === 0 ? scan.out : undefined;
}
/** `text` with every bracketed group emptied (`f(a, [b])` -> `f()`); undefined when brackets do not balance. */
function flatten(text) {
    const closers = [];
    let out = "";
    for (const char of text) {
        const closer = PAIRS[char];
        if (closer !== undefined) {
            if (closers.length === 0)
                out += char;
            closers.push(closer);
        }
        else if (char === ")" || char === "]" || char === "}") {
            if (closers.pop() !== char)
                return undefined;
            if (closers.length === 0)
                out += char;
        }
        else if (closers.length === 0) {
            out += char;
        }
    }
    return closers.length === 0 ? out : undefined;
}
/** A flat statement without its trailing `;` and whitespace. */
function bare(flat) {
    const text = flat.trim();
    return text.endsWith(";") ? text.slice(0, -1).trimEnd() : text;
}
/** Top-level statements of a skeleton: a line at bracket depth 0 that does not continue the one before starts one. */
function topLevelStatements(code) {
    const statements = [];
    let depth = 0;
    for (const line of code.split("\n")) {
        const last = statements.length - 1;
        if (depth === 0 && line.trim() !== "" && !CONTINUATION.test(line))
            statements.push(line);
        else if (last >= 0)
            statements[last] = `${statements[last] ?? ""}\n${line}`;
        for (const char of line) {
            if (PAIRS[char] !== undefined)
                depth += 1;
            else if (char === ")" || char === "]" || char === "}")
                depth -= 1;
            if (depth < 0)
                return undefined;
        }
    }
    return depth === 0 ? statements : undefined;
}
/** A function declaration (flat) runs nothing at load: its body (or none, for an overload) ends the statement. */
function declaredFunction(flat) {
    const text = bare(flat);
    return !text.includes("=") && (text.endsWith("{}") || !text.includes("{"));
}
/**
 * An initializer evaluated at load that cannot throw or act: a function value (its body runs later) or an expression
 * of literals only. Reading any name can throw (`missingGlobal`, `config.missing.key`, a binding still in its TDZ).
 */
function pureInitializer(text) {
    const flat = flatten(text.trim());
    if (flat === undefined)
        return false;
    const arrow = ARROW.exec(flat);
    if (arrow)
        return !(arrow[1] ?? "").includes(",");
    if (/^(?:async\s+)?function\b/u.test(flat))
        return declaredFunction(flat);
    if (CALL.test(text))
        return false;
    for (const [name] of text.matchAll(NAME_READ)) {
        if (!LITERAL_WORDS.has(name))
            return false;
    }
    return true;
}
/** `text` split at commas outside brackets. */
function topLevelParts(text) {
    const parts = [""];
    let depth = 0;
    for (const char of text) {
        if (PAIRS[char] !== undefined)
            depth += 1;
        else if (char === ")" || char === "]" || char === "}")
            depth -= 1;
        const last = parts.length - 1;
        if (char === "," && depth === 0)
            parts.push("");
        else
            parts[last] = `${parts[last] ?? ""}${char}`;
    }
    return parts;
}
/** A class runs code at load through its heritage expression, decorators and static initializers or blocks. */
function pureClass(statement, flat) {
    const text = bare(flat);
    if (!text.endsWith("{}") || text.indexOf("{") !== text.length - 2 || /\bextends\b/u.test(text))
        return false;
    for (const match of statement.matchAll(STATIC_CODE)) {
        if (match[1] === undefined || !pureInitializer(match[1]))
            return false;
    }
    return true;
}
/** `const a = 1, b = () => c()`: pure when every declarator is a plain name whose initializer is pure. */
function pureBinding(text) {
    return topLevelParts(text.replace(BINDING, "")).every((part) => {
        const declarator = /^\s*[\w$]+\s*(?::[^=]*)?(?:=(?![=>])([^]*))?$/u.exec(part);
        return declarator !== null && (declarator[1] === undefined || pureInitializer(declarator[1]));
    });
}
function pureDeclaration(statement) {
    const trimmed = statement.trim();
    const exported = /^export\b/u.test(trimmed);
    const afterExport = trimmed.replace(/^export\s*/u, "");
    const isDefault = exported && /^default\b/u.test(afterExport);
    const text = isDefault ? afterExport.replace(/^default\s*/u, "") : afterExport;
    const flat = flatten(text);
    if (flat === undefined)
        return false;
    if (/^(?:async\s+)?function\b/u.test(flat))
        return declaredFunction(flat);
    if (/^(?:abstract\s+)?class\b/u.test(flat))
        return pureClass(text, flat);
    if (isDefault)
        return pureInitializer(text);
    if (DECLARATION.test(flat))
        return true;
    if (/^(?:const\s+)?enum\b/u.test(flat))
        return false;
    if (BINDING.test(flat))
        return pureBinding(text);
    if (exported)
        return /^(?:\{\}|\*|as\s+namespace\b)/u.test(flat);
    if (/^import\b/u.test(flat))
        return !/^import\s*(?:""|\(|\.)/u.test(flat);
    return bare(flat) === "\"\"";
}
/** True when the module's own top level only declares bindings, so loading it runs nothing that can fail or act. */
export function topLevelSideEffectFree(source) {
    const code = codeSkeleton(source);
    const statements = code === undefined ? undefined : topLevelStatements(code);
    return statements !== undefined && statements.every(pureDeclaration);
}
/** Loading `file` runs only declarations: it and everything it loads (`loads`) pass `fileFree`, memoized in `known`. */
export function loadsSideEffectFree(file, loads, fileFree, known) {
    const seen = new Set([file]);
    for (const next of seen) {
        const free = known.get(next) ?? fileFree(next);
        known.set(next, free);
        if (!free)
            return false;
        for (const loaded of loads.get(next) ?? [])
            seen.add(loaded);
    }
    return true;
}
/** `{ a, b as c, type T }` -> a, c (type-only entries skipped). */
function listedNames(text, names) {
    for (const entry of text.slice(text.indexOf("{") + 1, text.indexOf("}")).split(",")) {
        const tokens = entry.trim().split(/\s+/u).filter(Boolean);
        if (tokens.length === 0 || (tokens[0] === "type" && tokens.length > 1 && tokens[1] !== "as"))
            continue;
        names.add((tokens.length >= 3 && tokens.at(-2) === "as" ? tokens.at(-1) : tokens[0]) ?? "");
    }
}
/** `export function f`, `export class C`, `export const a = 1, b = 2` -> its names; undefined when not listable. */
function declaredNames(text) {
    const binding = /^export\s+(?:const|let|var)\s/u.exec(text);
    if (binding) {
        const names = [];
        for (const part of topLevelParts(text.slice(binding[0].length))) {
            const name = /^\s*([\w$]+)/u.exec(part)?.[1];
            if (name === undefined)
                return undefined;
            names.push(name);
        }
        return names;
    }
    const words = text.replace(/^export\s+/u, "").replaceAll("*", " ").split(/\s+/u).filter(Boolean);
    const keyword = words.findIndex((word) => ["function", "class", "enum"].includes(word));
    const name = keyword < 0 ? undefined : /^[\w$]+/u.exec(words[keyword + 1] ?? "")?.[0];
    return name === undefined ? undefined : [name];
}
/** One export statement's runtime names into `names`; false when they cannot be listed (`export *`, destructuring). */
function exportStatementNames(text, names) {
    if (!/^export\b/u.test(text) || /^export\s+(?:declare|type|interface)\b/u.test(text))
        return true;
    if (/^export\s+default\b/u.test(text)) {
        names.add("default");
        return true;
    }
    if (/^export\s*\{/u.test(text)) {
        listedNames(text, names);
        return true;
    }
    if (/^export\s*\*/u.test(text)) {
        const rest = text.replace(/^export\s*\*/u, "").trim();
        if (!rest.startsWith("as "))
            return false;
        names.add(rest.slice(3).trim().split(/\s/u, 1)[0] ?? "");
        return true;
    }
    const declared = declaredNames(text);
    for (const name of declared ?? [])
        names.add(name);
    return declared !== undefined;
}
/**
 * The runtime names a module exports (types excluded), or undefined when they cannot be listed (`export *`,
 * destructured exports, an unreadable statement). A barrel re-exporting a name missing here fails ESM linking.
 */
export function runtimeExportNames(source) {
    const code = codeSkeleton(source);
    const statements = code === undefined ? undefined : topLevelStatements(code);
    if (statements === undefined)
        return undefined;
    const names = new Set();
    return statements.every((statement) => exportStatementNames(statement.trim(), names)) ? names : undefined;
}
