/**
 * Import and re-export parsing for the affected-test selector (moved from Code `tools/checks/eslint-scope.ts`,
 * repo-template#549). Pure: no file system, no git.
 *
 * Type-only syntax never loads a module, so it is no edge (repo-template#589): `import type`, `export type`,
 * `typeof import("x")`, a type-position `import("x").T`, and `type`-marked named specifiers. A statement whose named
 * specifiers are all `type`-marked still loads the module (Node strips it to `import {} from "x"`), so it is a load
 * of no names: it runs the module without using any binding.
 */
import path from "node:path";

const IMPORTABLE_EXTENSIONS = Object.freeze([".cjs", ".cts", ".js", ".jsx", ".mjs", ".mts", ".ts", ".tsx"]);

/**
 * One runtime dependency of a source file on a module specifier.
 * - load: the file uses `names` of the module ("*" for a namespace, `require()` or `import()`; empty for a bare load
 *   such as `import "./x"`, which only runs the module);
 * - reexport: `export { there as here } from` hands the module's `there` on as `here` ("*" = `export * as here`);
 * - reexport-all: `export * from` hands on every name but `default`.
 */
export type ModuleEdge =
  | { readonly kind: "load"; readonly specifier: string; readonly names: "*" | readonly string[] }
  | { readonly kind: "reexport"; readonly specifier: string; readonly names: readonly (readonly [here: string, there: string])[] }
  | { readonly kind: "reexport-all"; readonly specifier: string };

const IDENTIFIER = String.raw`[A-Za-z_$][\w$]*`;
const QUOTED = String.raw`(["'])([^"'\n]+)\1`;
/** `import [type] [Default][, ]{ ... } | * as ns from "x"`. */
const IMPORT_FROM = new RegExp(
  String.raw`\bimport\s+(type\s+(?!from\b))?(?:(${IDENTIFIER})\s*,?\s*)?(\*\s*as\s+(${IDENTIFIER})|\{[^{}]*\})?\s*from\s*(["'])([^"'\n]+)\5`,
  "g",
);
/** `const ns = [await] ` or `const { a, b: c } = [await] ` right before `import(` / `require(`. */
const BOUND_CALL_PREFIX = new RegExp(String.raw`\b(?:const|let|var)\s+(?:(${IDENTIFIER})|\{([^{}]*)\})\s*=\s*(?:await\s+)?$`);
/** `import "x"`: a bare load. */
const IMPORT_BARE = new RegExp(String.raw`\bimport\s*${QUOTED}`, "g");
/** `export [type] { ... } | * [as ns] from "x"`. */
const EXPORT_FROM = new RegExp(
  String.raw`\bexport\s+(type\s+)?(\*(?:\s*as\s+(?:${IDENTIFIER}|"[^"\n]*"|'[^'\n]*'))?|\{[^{}]*\})\s*from\s*(["'])([^"'\n]+)\3`,
  "g",
);
/** Any `import ... from "x"` / `export ... from "x"` statement, read leniently. */
const STATEMENT_FROM = /\b(?:import|export)\b([^;'"`]*?)\bfrom\s*(["'])([^"'\n]+)\2/g;
const REQUIRE_CALL = new RegExp(String.raw`\brequire\s*\(\s*${QUOTED}\s*\)`, "g");
const DYNAMIC_IMPORT = new RegExp(String.raw`\bimport\s*\(\s*${QUOTED}\s*([,)])`, "g");
/** Text right before `require(`, when it is the right side of a type-only `import type X = require("x")`. */
const TYPE_IMPORT_EQUALS_PREFIX = new RegExp(String.raw`\bimport\s+type\s+${IDENTIFIER}\s*=\s*$`);
/** Promise members a runtime `import("x").` can be followed by; any other member is a type position. */
const PROMISE_MEMBERS = new Set(["then", "catch", "finally"]);

function normalizePath(file: string): string {
  return file.replaceAll("\\", "/").replace(/^\.\//, "");
}

function unquote(name: string): string {
  return name.replace(/^(["'])(.*)\1$/s, "$2");
}

/** A capture group, "" when it did not participate. */
function group(match: RegExpMatchArray, index: number): string {
  return match[index] ?? "";
}

/** `{ a, b as c, type d, default as e }` -> [[local-or-exported, module name]] without `type`-marked entries. */
function namedSpecifiers(list: string): [string, string][] {
  const body = list.slice(1, -1).replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/\/\/[^\n]*/g, "");
  const pairs: [string, string][] = [];
  for (const raw of body.split(",")) {
    const entry = raw.trim();
    if (entry === "" || /^type\s+(?!as\s*$)\S/.test(entry)) continue;
    const match = /^(\S+?)(?:\s+as\s+(\S+))?$/s.exec(entry);
    if (!match) continue;
    const there = unquote(group(match, 1));
    pairs.push([unquote(match[2] ?? there), there]);
  }
  return pairs;
}

/**
 * True when an identifier occurrence reads no value: `typeof ns`, or prose in a comment or string (another word
 * follows, other than `as`/`satisfies`; a quote or a `/segment` follows, as in a path).
 */
function proseOrType(before: string, after: string): boolean {
  if (/\btypeof\s+$/.test(before)) return true;
  const next = /^\s*([A-Za-z_$][\w$]*)/.exec(after)?.[1];
  if (next !== undefined) return next !== "as" && next !== "satisfies";
  return /^["']|^\/\w/.test(after);
}

/**
 * Members a source reads from the module namespace bound to `name` (`name.x`, `name?.x`, `Reflect.get(name, "x")`,
 * `"x" in name`), outside `[from, to)` where it is declared. Undefined when the binding is used any other way (passed
 * on, indexed, spread): then any name may be.
 */
function namespaceUses(source: string, name: string, from: number, to: number): string[] | undefined {
  const used = new Set<string>();
  const escaped = name.replaceAll("$", String.raw`\$`);
  const keyed = new RegExp(String.raw`Reflect\.(?:get|has)\(\s*${escaped}\s*,\s*["']([\w$]+)["']|["']([\w$]+)["']\s+in\s+${escaped}(?![\w$])`, "g");
  const keyedAt = new Set<number>();
  for (const match of source.matchAll(keyed)) {
    used.add(match[1] ?? group(match, 2));
    keyedAt.add(match.index + (match[1] === undefined ? match[0].lastIndexOf(name) : match[0].indexOf(name, "Reflect.get(".length)));
  }
  for (const match of source.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped}(?![\w$])`, "g"))) {
    if ((match.index >= from && match.index < to) || keyedAt.has(match.index)) continue;
    const after = source.slice(match.index + name.length, match.index + name.length + 120);
    const member = /^\s*\??\.\s*([A-Za-z_$][\w$]*)/.exec(after);
    if (member) used.add(group(member, 1));
    else if (!proseOrType(source.slice(Math.max(0, match.index - 16), match.index), after)) return undefined;
  }
  return [...used];
}

/** Property names a destructuring pattern `{ a, b: c, d = 1 }` reads; undefined for a rest element (any name). */
function destructuredNames(pattern: string): string[] | undefined {
  const names: string[] = [];
  for (const raw of pattern.split(",")) {
    const entry = raw.trim();
    if (entry.startsWith("...")) return undefined;
    const name = /^([A-Za-z_$][\w$]*)/.exec(entry)?.[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

/** Names a `require()`/`import()` call at `index` loads, from what its `const` binding reads; undefined for any name. */
function callUses(source: string, index: number, end: number): string[] | undefined {
  const bound = BOUND_CALL_PREFIX.exec(source.slice(Math.max(0, index - 200), index));
  if (!bound || !/^\s*(?:;|\n|$)/.test(source.slice(end, end + 2))) return undefined;
  if (bound[2] !== undefined) return destructuredNames(bound[2]);
  return namespaceUses(source, group(bound, 1), index - bound[0].length, end);
}

function importEdge(match: RegExpMatchArray, source: string): ModuleEdge | undefined {
  const [, typeOnly, defaultName, clause, namespace, , specifier] = match;
  if (typeOnly !== undefined || specifier === undefined || (defaultName === undefined && clause === undefined)) return undefined;
  const start = match.index ?? 0;
  let names: string[] | undefined = [];
  if (namespace !== undefined) names = namespaceUses(source, namespace, start, start + match[0].length);
  else if (clause !== undefined) names = namedSpecifiers(clause).map(([, there]) => there);
  if (names === undefined) return { kind: "load", specifier, names: "*" };
  if (defaultName !== undefined) names.unshift("default");
  // `import { type A } from "x"` (every specifier type-marked) uses no binding but still runs the module.
  return { kind: "load", specifier, names };
}

function exportEdge(match: RegExpMatchArray): ModuleEdge | undefined {
  const [, typeOnly, clause, , specifier] = match;
  if (typeOnly !== undefined || clause === undefined || specifier === undefined) return undefined;
  if (clause === "*") return { kind: "reexport-all", specifier };
  if (clause.startsWith("*")) return { kind: "reexport", specifier, names: [[unquote(clause.replace(/^\*\s*as\s+/, "")), "*"]] };
  // `export { type A } from "x"` hands on nothing but still runs the module.
  return { kind: "reexport", specifier, names: namedSpecifiers(clause) };
}

/** True when the `import("x")` at `index` (match length `length`) is a type position: `typeof import("x")`, `import("x").T`. */
function typePositionImport(source: string, index: number, length: number, closer: string): boolean {
  if (/\btypeof\s*$/.test(source.slice(Math.max(0, index - 40), index))) return true;
  if (closer !== ")") return false;
  const member = /^\s*\.\s*([A-Za-z_$][\w$]*)/.exec(source.slice(index + length, index + length + 80));
  return member !== null && !PROMISE_MEMBERS.has(group(member, 1));
}

/** A `require()` or `import()` call: every name, unless a `const` binding shows which it reads. */
function callEdge(source: string, match: RegExpMatchArray): ModuleEdge {
  const index = match.index ?? 0;
  return { kind: "load", specifier: group(match, 2), names: callUses(source, index, index + match[0].length) ?? "*" };
}

/**
 * Runtime module edges a source declares, in source order per statement kind. Bare specifiers (packages) are
 * included; callers resolve relative ones with `resolveImportCandidates`.
 */
export function parseModuleEdges(source: string): ModuleEdge[] {
  const edges: ModuleEdge[] = [];
  const read = new Set<number>();
  const statements = [
    ...[...source.matchAll(IMPORT_FROM)].map((match) => ({ match, edge: importEdge(match, source) })),
    ...[...source.matchAll(EXPORT_FROM)].map((match) => ({ match, edge: exportEdge(match) })),
  ];
  for (const { match, edge } of statements) {
    read.add(match.index + match[0].length);
    if (edge) edges.push(edge);
  }
  // A statement the forms above cannot read (a brace inside a comment in its clause, say) still loads its module:
  // count it as using every name, unless it is type-only.
  for (const match of source.matchAll(STATEMENT_FROM)) {
    if (read.has(match.index + match[0].length) || /^\s*type\s/.test(group(match, 1))) continue;
    edges.push({ kind: "load", specifier: group(match, 3), names: "*" });
  }
  for (const match of source.matchAll(IMPORT_BARE)) edges.push({ kind: "load", specifier: group(match, 2), names: [] });
  for (const match of source.matchAll(REQUIRE_CALL)) {
    if (!TYPE_IMPORT_EQUALS_PREFIX.test(source.slice(Math.max(0, match.index - 120), match.index))) edges.push(callEdge(source, match));
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT)) {
    if (!typePositionImport(source, match.index, match[0].length, group(match, 3))) edges.push(callEdge(source, match));
  }
  return edges;
}

/** Relative specifiers (`./x`, `../y`) a source loads at runtime: imports, re-exports, `require()` and `import()`. */
export function parseImportSpecifiers(source: string): string[] {
  const specs = new Set<string>();
  for (const edge of parseModuleEdges(source)) if (edge.specifier.startsWith(".")) specs.add(edge.specifier);
  return [...specs];
}

function extensionCandidates(file: string): string[] {
  const normalized = normalizePath(file);
  const parsed = path.posix.parse(normalized);
  const candidates = new Set<string>([normalized]);
  const extensionMap: Record<string, readonly string[]> = {
    ".js": [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx"],
    ".jsx": [".jsx", ".tsx"],
    ".mjs": [".mjs", ".mts"],
    ".cjs": [".cjs", ".cts"],
  };
  const replacements = extensionMap[parsed.ext] ?? (parsed.ext ? [parsed.ext] : IMPORTABLE_EXTENSIONS);
  if (parsed.ext) {
    for (const extension of replacements) {
      candidates.add(`${parsed.dir}/${parsed.name}${extension}`.replace(/^\.\//, ""));
    }
  } else {
    for (const extension of IMPORTABLE_EXTENSIONS) candidates.add(`${normalized}${extension}`);
  }
  const initialCandidates = new Set(candidates);
  for (const candidate of initialCandidates) {
    for (const extension of IMPORTABLE_EXTENSIONS) candidates.add(`${candidate}/index${extension}`);
  }
  return [...candidates];
}

/** Repo paths a relative specifier in `fromFile` may load (extension swaps and `index.*`); empty for bare specifiers. */
export function resolveImportCandidates(fromFile: string, specifier: string): string[] {
  if (!specifier.startsWith(".")) return [];
  const fromDir = path.posix.dirname(normalizePath(fromFile));
  return extensionCandidates(path.posix.normalize(path.posix.join(fromDir, specifier)));
}
