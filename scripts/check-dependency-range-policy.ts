#!/usr/bin/env node
/**
 * Dependency range policy check (spencer-shadley/repo-template#622, evicted from
 * spencer-shadley/code; parent spencer-shadley/code#18402, original code#7361 / code#7100).
 *
 * Registry dependencies must float on patch/minor (^ or ~ ranges). An exact
 * semver pin is a finding unless contracts/toolchain/dependency-range-policy.v1.json
 * records a non-empty reason for that package. `save-exact=true` in .npmrc is a
 * finding. Offline and read-only by default.
 *
 * No pins (code#7739, code#15190): a git dependency whose ref is a commit SHA or a
 * version tag is a `git-ref-pin` finding with no allowlist. Any fleet package
 * (@spencer-shadley/*, a fleet repo name or scope) with any version spec is an
 * `internal-version-pin` finding with no allowlist. Consume the default-branch tip
 * (`github:owner/repo`, optionally `#path:` or `#<branch>`). `--all-repos` sweeps
 * every package.json under repos/. Engine ceilings stay warnings and never change
 * the exit status. An exact packageManager differing from the workspace Corepack
 * declaration fails as `exact-package-manager-pin` (code#14380). When run against a
 * root carrying Code's retirement-registry-data.ts, the same command fails when a
 * no-pins mechanism from NO_PINS_MECHANISM_PATTERNS is reintroduced.
 *
 * ADR ts-direct-runtime-boundaries section 5 (code#18402, repo-template#622), warn-only
 * (severity: "warning", never exit-failing / never blocking):
 *   - `internal-prepare-dist` — internal package emits TS-to-JS through `scripts.prepare`,
 *     or runtime `exports`/`main`/`bin` point at `dist/`, without a documented ADR
 *     `boundaryClass` tag.
 *   - `internal-build-allowlist` — internal package entry appears enabled in `allowBuilds`
 *     or `onlyBuiltDependencies` (package.json or pnpm-workspace.yaml).
 *   - `raw-ts-at-node_modules-boundary` — a `.ts` runtime export is consumed through a
 *     `github:` / `git+https:` install.
 * `--all-repos --file-issues` files one deduped issue per repository and ADR code through
 * governed `fleet-cli gh issue-list` / `fleet-cli gh issue-create` within a 15s budget.
 *
 * Warn-only no-pins canary signals (code#16304, SP-2): exact packageManager matching the
 * Corepack declaration (`exact-package-manager-declaration`), exact or upper-bounded
 * `devEngines` versions, exact external registry versions in fleet sweeps
 * (`exact-external-pin`), and commit-keyed `allowBuilds` / `onlyBuiltDependencies` keys
 * (`commit-keyed-allow-builds`).
 */
import { spawnSync } from "node:child_process";
import {
  closeSync,
  type Dirent,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface ExactPin {
  package: string;
  reason: string;
  issue?: string;
}

export interface Policy {
  exactPins: ExactPin[];
}

export interface Finding {
  code: string;
  package?: string;
  field?: string;
  spec?: string;
  detail: string;
  severity?: "warning";
}

export interface FileFinding extends Finding {
  file: string;
}

export interface ScanFleetReport {
  findings: FileFinding[];
  scannedRepos: number;
  scannedManifests: number;
}

export interface FleetCliResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type FleetCliRunner = (
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
  timeoutMs?: number,
) => FleetCliResult;

export interface FileBoundaryIssuesOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  budgetMs?: number;
  maxIssues?: number;
  startOffset?: number;
}

export interface WorkspaceBuilds {
  allowBuilds: Record<string, unknown>;
  onlyBuiltDependencies: string[];
}

interface IssueListRow {
  number?: number;
  title?: string;
  state?: string;
}

const DEP_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const NON_REGISTRY =
  /^(?:git\+|git:|github:|gitlab:|bitbucket:|https?:|file:|link:|workspace:|catalog:|npm:|portal:|patch:)/u;
const EXACT_SEMVER =
  /^[=v]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

const BOUNDARY_CLASSES = new Set([
  "cli-hot-startup",
  "standalone-container-bundle",
  "cloud-bootstrap",
  "browser-ui",
  "browser-extension",
  "edge-worker",
  "data-artifact",
  "external-npm-prepack",
]);

const BOUNDARY_CODES = new Set([
  "internal-prepare-dist",
  "internal-build-allowlist",
  "raw-ts-at-node_modules-boundary",
]);

const CATCHALL_REPOS = new Set([
  "spencer-shadley/code",
  "spencer-shadley/agent-orchestrator",
]);

const CATCHALL_JUSTIFICATION =
  "Warn-only ADR ts-direct-runtime-boundaries section 5 boundary finding owned by this repository (spencer-shadley/code#18402)";

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".claude",
  ".code-owner",
  "fixtures",
  "__fixtures__",
  "testdata",
  "dist",
  "build",
  "coverage",
  "vendor",
  ".worktrees",
]);

const MECHANISM_SCAN_EXEMPT = [
  "tools/checks/repo/integrity/meta/retirement-registry-data.ts",
  "tools/checks/repo/integrity/meta/retirement-steers.test.ts",
  "tools/checks/repo/integrity/meta/retirement-steers.ts",
  "tools/checks/toolchain/check-dependency-range-policy.ts",
  "tools/checks/toolchain/check-dependency-range-policy.selfcheck.ts",
  "scripts/check-dependency-range-policy.ts",
  "scripts/check-dependency-range-policy.selfcheck.ts",
];

/** Bounded well under the canary budget; a probe that cannot answer in time keeps the finding. */
const PROBE_TIMEOUT_MS = 10_000;
/** Bounds one sweep's writes; the next sweep files the rest. */
const MAX_ISSUES_PER_RUN = 5;
/** Keeps filing inside no-pins-fleet-sweep's 35s canary smoke timeout. */
const FILING_BUDGET_MS = 15_000;

const DIRECT_BUNDLER = /\b(?:tsup|esbuild|rollup|vite|webpack|swc)\b/u;
const DIRECT_TSC = /\b(?:tsc|tsgo)\b/u;
const SCRIPT_BUILD_CALL = /\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(build(?::[\w-]+)?)\b/gu;
const DIST_OUTPUT_HINT = /(?:--out(?:dir|file)\b|\bdist[/\\])/u;
const DIST_TARGET = /^(?:\.\/)?dist\//u;
const GIT_INSTALL = /^(?:github:|git\+https:)/u;
const RAW_TS_TARGET = /\.[mc]?tsx?$/u;
const DTS_TARGET = /\.d\.[mc]?ts$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonObject(filePath: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parsePolicyObject(raw: unknown): Policy {
  if (!isRecord(raw) || !Array.isArray(raw["exactPins"])) return { exactPins: [] };
  const exactPins: ExactPin[] = [];
  for (const item of raw["exactPins"]) {
    if (!isRecord(item) || typeof item["package"] !== "string") continue;
    const reason = typeof item["reason"] === "string" ? item["reason"] : "";
    const issue = typeof item["issue"] === "string" ? item["issue"] : undefined;
    exactPins.push({ package: item["package"], reason, ...(issue ? { issue } : {}) });
  }
  return { exactPins };
}

export function isExactSpec(spec: string): boolean {
  const s = spec.trim();
  if (NON_REGISTRY.test(s)) return false;
  return EXACT_SEMVER.test(s);
}

/**
 * A union stays open if any alternative accepts future majors. Ignore lower-bound
 * operands when looking for explicit caps, caret/tilde ranges and numeric shorthands.
 */
function hasEngineCeiling(spec: string): boolean {
  return spec.split("||").every((alternative) => {
    const range = alternative
      .replace(/^\s*\S+\s+-\s+/u, "")
      .replaceAll(/(?:^|\s)>=?\s*\S+/gu, " ");
    return /(?:^|\s)(?:<=?\s*|[=~^]\s*)?v?\d/u.test(range);
  });
}

/** A git dependency ref that fixes a commit or a version tag (a branch name or no ref is the tip). */
export function isGitRefPin(spec: string): boolean {
  const s = spec.trim();
  const isGitUrl =
    /^(?:git\+|git:|github:|gitlab:|bitbucket:)/u.test(s) ||
    /^[\w.-]+\/[\w.-]+#/u.test(s) ||
    /^(?:https?:\/\/[^#]+\.git|git@[^#]+\.git)#/u.test(s);
  if (!isGitUrl) return false;
  const hash = s.indexOf("#");
  if (hash < 0) return false;
  return s
    .slice(hash + 1)
    .split("&")
    .some((raw) => {
      if (/^(?:commit|tag):/u.test(raw)) return true;
      if (raw === "" || raw.startsWith("path:") || raw.startsWith("semver:")) return false;
      return (
        /^[0-9a-f]{7,40}$/iu.test(raw) ||
        /^v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/u.test(raw)
      );
    });
}

/** A fleet package: the @spencer-shadley scope, a fleet repo name, or a scope named after a fleet repo. */
export function isInternalName(
  name: string,
  fleetRepos: ReadonlySet<string> = new Set(),
): boolean {
  if (name.startsWith("@spencer-shadley/") || fleetRepos.has(name)) return true;
  if (!name.startsWith("@")) return false;
  const scope = name.slice(1).split("/", 1)[0] ?? "";
  return fleetRepos.has(scope);
}

/**
 * Internal packages follow the tip (no-pins): git without a pin ref, workspace:, file:, link:,
 * latest or *; any version spec, range or exact, is a pin.
 */
export function isInternalVersionPin(spec: string): boolean {
  const s = spec.trim();
  if (s === "" || s === "*" || s === "latest" || /^(?:workspace|file|link|portal):/u.test(s)) {
    return false;
  }
  if (
    /^(?:git\+|git:|github:|gitlab:|bitbucket:|https?:)/u.test(s) ||
    /^[\w.-]+\/[\w.-]+(?:#|$)/u.test(s)
  ) {
    return false;
  }
  return true;
}

/** A build-permission key fixed to a commit: a whole 40-hex URL/ref segment or a short SHA git fragment. */
export function isCommitKeyedBuildKey(key: string): boolean {
  const s = key.trim();
  const at = s.indexOf("@", s.startsWith("@") ? 1 : 0);
  const spec = at < 0 ? "" : s.slice(at + 1);
  if (!/^(?:[a-z][a-z0-9+.-]*:|git@|[\w.-]+\/[\w.-]+#)/iu.test(spec)) return false;
  return (
    /[/#:&](?:commit:)?[0-9a-f]{40}(?=$|[&/?])/iu.test(spec) ||
    /[#&](?:commit:)?[0-9a-f]{7,39}(?=&|$)/iu.test(spec)
  );
}

/** Advance past a YAML single- or double-quoted token starting at `start`, returning closing index or -1. */
function findYamlQuoteEnd(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (quote === '"' && ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "'" && ch === "'" && text[i + 1] === "'") {
      i += 2;
      continue;
    }
    if (ch === quote) return i;
    i += 1;
  }
  return -1;
}

/** Strip a YAML comment (# preceded by whitespace or start-of-line) outside quotes. */
function stripYamlComment(line: string): string {
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const end = findYamlQuoteEnd(line, i);
      if (end < 0) return line.trimEnd();
      i = end + 1;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/u.test(line[i - 1] ?? ""))) {
      return line.slice(0, i).trimEnd();
    }
    i += 1;
  }
  return line.trimEnd();
}

function unquoteYamlScalar(raw: string): string | null {
  const s = raw.trim();
  if (s === "") return "";
  if (s.startsWith('"')) {
    if (s.length < 2 || !s.endsWith('"')) return null;
    try {
      const parsed: unknown = JSON.parse(s);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  if (s.startsWith("'")) {
    if (s.length < 2 || !s.endsWith("'")) return null;
    return s.slice(1, -1).replaceAll("''", "'");
  }
  return s;
}

function parseYamlValueScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~" || s === "") return null;
  return unquoteYamlScalar(s) ?? s;
}

/** Split top-level comma-separated entries inside a flow `[...]` or `{...}` body. */
function splitFlowEntries(inner: string): string[] | null {
  const items: string[] = [];
  let start = 0;
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      const end = findYamlQuoteEnd(inner, i);
      if (end < 0) return null;
      i = end + 1;
      continue;
    }
    if (ch === ",") {
      items.push(inner.slice(start, i).trim());
      start = i + 1;
    }
    i += 1;
  }
  const tail = inner.slice(start).trim();
  if (tail.length > 0) items.push(tail);
  return items;
}

/** Find the colon separating key and value in a YAML mapping entry (ignoring colons inside quotes/URLs). */
function findMappingColon(entry: string, requireSpaceAfter = true): number {
  let lastValid = -1;
  let i = 0;
  while (i < entry.length) {
    const ch = entry[i];
    if (ch === '"' || ch === "'") {
      const end = findYamlQuoteEnd(entry, i);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (ch === ":") {
      const next = entry[i + 1];
      if (next === undefined || /\s/u.test(next)) return i;
      if (!requireSpaceAfter && i > 0) lastValid = i;
    }
    i += 1;
  }
  return lastValid;
}

function collectFlowBlock(
  lines: readonly string[],
  startIndex: number,
  initial: string,
  closeChar: "]" | "}",
): { body: string; nextIndex: number } | null {
  let combined = initial;
  let idx = startIndex;
  while (!combined.trimEnd().endsWith(closeChar)) {
    idx += 1;
    if (idx >= lines.length) return null;
    const part = stripYamlComment(lines[idx] ?? "").trim();
    if (part) combined = `${combined} ${part}`;
  }
  const trimmed = combined.trim();
  return { body: trimmed.slice(1, -1).trim(), nextIndex: idx };
}

function parseFlowSequence(body: string): string[] | null {
  if (body === "") return [];
  const rawItems = splitFlowEntries(body);
  if (!rawItems) return null;
  const out: string[] = [];
  for (const item of rawItems) {
    if (item === "") continue;
    const scalar = unquoteYamlScalar(item);
    if (scalar === null) return null;
    out.push(scalar);
  }
  return out;
}

function parseFlowMapping(body: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  if (body === "") return out;
  const rawItems = splitFlowEntries(body);
  if (!rawItems) return null;
  for (const item of rawItems) {
    if (item === "") continue;
    const colon = findMappingColon(item, false);
    if (colon < 0) return null;
    const key = unquoteYamlScalar(item.slice(0, colon));
    if (key === null || key === "") return null;
    out[key] = parseYamlValueScalar(item.slice(colon + 1));
  }
  return out;
}

function applyBlockEntry(
  content: string,
  section: "allowBuilds" | "onlyBuiltDependencies",
  target: WorkspaceBuilds,
): void {
  if (section === "onlyBuiltDependencies") {
    if (!content.startsWith("-")) return;
    const item = unquoteYamlScalar(content.slice(1).trim());
    if (item) target.onlyBuiltDependencies.push(item);
    return;
  }
  const colon = findMappingColon(content, true);
  if (colon < 0) return;
  const key = unquoteYamlScalar(content.slice(0, colon));
  if (key) target.allowBuilds[key] = parseYamlValueScalar(content.slice(colon + 1));
}

function collectBlockSection(
  lines: readonly string[],
  startIndex: number,
  section: "allowBuilds" | "onlyBuiltDependencies",
  target: WorkspaceBuilds,
): number {
  let idx = startIndex;
  while (idx + 1 < lines.length) {
    const raw = stripYamlComment(lines[idx + 1] ?? "");
    if (raw.trim() === "") {
      idx += 1;
      continue;
    }
    const indentless = section === "onlyBuiltDependencies" && /^-\s/u.test(raw);
    if (!indentless && raw.search(/\S/u) <= 0) break;
    idx += 1;
    applyBlockEntry(raw.trim(), section, target);
  }
  return idx;
}

function parseWorkspaceSectionValue(
  lines: readonly string[],
  index: number,
  section: "allowBuilds" | "onlyBuiltDependencies",
  rest: string,
  target: WorkspaceBuilds,
): number | null {
  if (rest === "") return collectBlockSection(lines, index, section, target);
  if (section === "onlyBuiltDependencies" && rest.startsWith("[")) {
    const flow = collectFlowBlock(lines, index, rest, "]");
    const parsed = flow ? parseFlowSequence(flow.body) : null;
    if (!flow || !parsed) return null;
    target.onlyBuiltDependencies.push(...parsed);
    return flow.nextIndex;
  }
  if (section === "allowBuilds" && rest.startsWith("{")) {
    const flow = collectFlowBlock(lines, index, rest, "}");
    const parsed = flow ? parseFlowMapping(flow.body) : null;
    if (!flow || !parsed) return null;
    Object.assign(target.allowBuilds, parsed);
    return flow.nextIndex;
  }
  if (rest.startsWith("[") || rest.startsWith("{")) return null;
  return index;
}

/**
 * Zero-dependency parser for top-level `allowBuilds` and `onlyBuiltDependencies` in
 * `pnpm-workspace.yaml`. Supports block and single/multi-line flow forms; malformed YAML yields empty.
 */
export function parseWorkspaceBuilds(text: string): WorkspaceBuilds {
  const result: WorkspaceBuilds = { allowBuilds: {}, onlyBuiltDependencies: [] };
  const lines = text.split(/\r?\n/u);
  let i = 0;
  while (i < lines.length) {
    const raw = stripYamlComment(lines[i] ?? "");
    const match = raw.search(/\S/u) === 0 ? /^(["']?)(allowBuilds|onlyBuiltDependencies)\1:(.*)$/u.exec(raw) : null;
    if (!match) {
      i += 1;
      continue;
    }
    const section = match[2] === "allowBuilds" ? "allowBuilds" : "onlyBuiltDependencies";
    const next = parseWorkspaceSectionValue(lines, i, section, (match[3] ?? "").trim(), result);
    if (next === null) return { allowBuilds: {}, onlyBuiltDependencies: [] };
    i = next + 1;
  }
  return result;
}

/** Keys of the top-level allowBuilds map and onlyBuiltDependencies list in a pnpm-workspace.yaml. */
export function workspaceBuildKeys(text: string): string[] {
  const { allowBuilds, onlyBuiltDependencies } = parseWorkspaceBuilds(text);
  return [...Object.keys(allowBuilds), ...onlyBuiltDependencies];
}

function commitKeyedBuildFindings(keys: Iterable<string>, field: string): Finding[] {
  const findings: Finding[] = [];
  for (const key of keys) {
    if (isCommitKeyedBuildKey(key)) {
      findings.push({
        code: "commit-keyed-allow-builds",
        severity: "warning",
        field,
        spec: key,
        detail: `${field} key ${key} is fixed to a commit; key build permission by package name (internal packages consume the tip), see no-pins (code#7739)`,
      });
    }
  }
  return findings;
}

function engineSpecFinding(field: string, spec: string): Finding | undefined {
  if (isExactSpec(spec.trim().replace(/^=\s+/u, "="))) {
    return {
      code: "exact-engine-pin",
      severity: "warning",
      field,
      spec,
      detail: `${field} requires exactly ${spec}`,
    };
  }
  if (hasEngineCeiling(spec)) {
    return {
      code: "upper-bound-engine-pin",
      severity: "warning",
      field,
      spec,
      detail: `${field} caps supported versions at ${spec}`,
    };
  }
  return undefined;
}

/** Exact or upper-bounded devEngines.runtime / devEngines.packageManager versions (a single entry or an array). */
function devEngineFindings(manifest: Record<string, unknown>): Finding[] {
  const findings: Finding[] = [];
  const devEngines = manifest["devEngines"];
  if (!isRecord(devEngines)) return findings;
  for (const kind of ["runtime", "packageManager"] as const) {
    const raw = devEngines[kind];
    for (const entry of Array.isArray(raw) ? raw : [raw]) {
      if (!isRecord(entry) || typeof entry["version"] !== "string") continue;
      const name = typeof entry["name"] === "string" ? entry["name"] : kind;
      const hit = engineSpecFinding(`devEngines.${kind}(${name}).version`, entry["version"]);
      if (hit) findings.push(hit);
    }
  }
  return findings;
}

function packageManagerFinding(
  manifest: Record<string, unknown>,
  corepackPackageManager?: string,
): Finding | undefined {
  const manager = manifest["packageManager"];
  if (typeof manager !== "string") return undefined;
  const version = /^(?:@[\w.-]+\/)?[\w.-]+@(.+)$/u.exec(manager)?.[1];
  if (!version || !isExactSpec(version)) return undefined;
  if (manager !== corepackPackageManager) {
    return {
      code: "exact-package-manager-pin",
      field: "packageManager",
      spec: manager,
      detail: `packageManager selects exactly ${manager}; repeat the workspace Corepack declaration or consume the package manager's current release`,
    };
  }
  return {
    code: "exact-package-manager-declaration",
    severity: "warning",
    field: "packageManager",
    spec: manager,
    detail: `packageManager declares exactly ${manager}; prefer a name-only devEngines.packageManager with an open engines floor (code#16304)`,
  };
}

function engineAndManagerFindings(
  manifest: Record<string, unknown>,
  corepackPackageManager?: string,
): Finding[] {
  const findings: Finding[] = [];
  const engines = manifest["engines"];
  if (isRecord(engines)) {
    for (const name of ["node", "pnpm"] as const) {
      const spec = engines[name];
      if (typeof spec !== "string") continue;
      const hit = engineSpecFinding(`engines.${name}`, spec);
      if (hit) findings.push(hit);
    }
  }
  const pmHit = packageManagerFinding(manifest, corepackPackageManager);
  if (pmHit) findings.push(pmHit);
  findings.push(...devEngineFindings(manifest));
  return findings;
}

function overrideTarget(key: string): string {
  const last = key.split(">").pop() ?? key;
  const at = last.lastIndexOf("@");
  return at > 0 ? last.slice(0, at) : last;
}

interface DepEvalContext {
  fleetRepos: ReadonlySet<string>;
  allow: ReadonlyMap<string, ExactPin>;
  used: Set<string>;
}

function evaluateDependencySpec(
  name: string,
  field: string,
  spec: unknown,
  ctx: DepEvalContext,
): Finding | undefined {
  if (typeof spec !== "string") return undefined;
  if (isInternalName(name, ctx.fleetRepos) && isInternalVersionPin(spec)) {
    return {
      code: "internal-version-pin",
      package: name,
      field,
      spec,
      detail: `${name}@${spec} is a fleet package with a version spec; any version spec is a pin, consume the tip (github:owner/repo, workspace: or no version), see no-pins (code#7739)`,
    };
  }
  if (isGitRefPin(spec)) {
    return {
      code: "git-ref-pin",
      package: name,
      field,
      spec,
      detail: `git dependency ${name} pins ${spec}; consume the default-branch tip (drop the #ref), see no-pins (code#7739)`,
    };
  }
  if (!isExactSpec(spec)) return undefined;
  if (ctx.allow.has(name)) {
    ctx.used.add(name);
    return undefined;
  }
  return {
    code: "exact-pin-no-reason",
    package: name,
    field,
    spec,
    detail: `exact pin ${name}@${spec} has no recorded reason; use a ^/~ range or add an exactPins entry`,
  };
}

function manifestBuildKeyFindings(pnpm: Record<string, unknown> | undefined): Finding[] {
  if (!pnpm) return [];
  const findings: Finding[] = [];
  if (isRecord(pnpm["allowBuilds"])) {
    findings.push(...commitKeyedBuildFindings(Object.keys(pnpm["allowBuilds"]), "pnpm.allowBuilds"));
  }
  if (Array.isArray(pnpm["onlyBuiltDependencies"])) {
    const keys = pnpm["onlyBuiltDependencies"].filter((k): k is string => typeof k === "string");
    findings.push(...commitKeyedBuildFindings(keys, "pnpm.onlyBuiltDependencies"));
  }
  return findings;
}

function npmrcSetsSaveExact(npmrc: string): boolean {
  for (const rawLine of npmrc.split(/\r?\n/u)) {
    const cleaned = rawLine.split(/[#;]/u, 1)[0]?.trim() ?? "";
    if (/^save-exact\s*=\s*true$/iu.test(cleaned)) return true;
  }
  return false;
}

function collectDependencyFindings(
  manifest: Record<string, unknown>,
  pnpm: Record<string, unknown> | undefined,
  ctx: DepEvalContext,
): Finding[] {
  const findings: Finding[] = [];
  for (const field of DEP_FIELDS) {
    const deps = manifest[field];
    if (!isRecord(deps)) continue;
    for (const [name, spec] of Object.entries(deps)) {
      const hit = evaluateDependencySpec(name, field, spec, ctx);
      if (hit) findings.push(hit);
    }
  }
  const overrides = pnpm && isRecord(pnpm["overrides"]) ? pnpm["overrides"] : undefined;
  for (const [k, s] of Object.entries(overrides ?? {})) {
    const hit = evaluateDependencySpec(overrideTarget(k), "pnpm.overrides", s, ctx);
    if (hit) findings.push(hit);
  }
  return findings;
}

export function evaluate(
  manifest: Record<string, unknown>,
  policy: Policy,
  npmrc?: string,
  fleetRepos: ReadonlySet<string> = new Set(),
  corepackPackageManager?: string,
): Finding[] {
  const pnpm = isRecord(manifest["pnpm"]) ? manifest["pnpm"] : undefined;
  const findings: Finding[] = [
    ...engineAndManagerFindings(manifest, corepackPackageManager),
    ...manifestBuildKeyFindings(pnpm),
  ];
  const allow = new Map<string, ExactPin>();
  for (const entry of policy.exactPins) {
    allow.set(entry.package, entry);
    if (!entry.reason || entry.reason.trim() === "") {
      findings.push({
        code: "allowlist-empty-reason",
        package: entry.package,
        detail: "exactPins entry has no recorded reason",
      });
    }
  }
  const used = new Set<string>();
  findings.push(...collectDependencyFindings(manifest, pnpm, { fleetRepos, allow, used }));
  for (const name of allow.keys()) {
    if (!used.has(name)) {
      findings.push({
        code: "stale-allowlist",
        package: name,
        detail: "exactPins entry matches no exact pin in the manifest",
      });
    }
  }
  if (npmrc !== undefined && npmrcSetsSaveExact(npmrc)) {
    findings.push({
      code: "save-exact-npmrc",
      detail: ".npmrc sets save-exact=true; new dependencies would be saved as exact pins",
    });
  }
  return findings;
}

function isDirEntry(parent: string, entry: Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(path.join(parent, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function shouldSkipDir(name: string): boolean {
  return SKIP_DIRS.has(name) || name.startsWith("node_modules.") || /^\..+-owner$/u.test(name);
}

function addLocalRepoDirNames(reposRoot: string, names: Set<string>): void {
  if (!existsSync(reposRoot)) return;
  let planes: Dirent[];
  try {
    planes = readdirSync(reposRoot, { withFileTypes: true });
  } catch {
    return;
  }
  for (const plane of planes) {
    if (!isDirEntry(reposRoot, plane)) continue;
    const planeDir = path.join(reposRoot, plane.name);
    let repos: Dirent[];
    try {
      repos = readdirSync(planeDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const repo of repos) {
      if (isDirEntry(planeDir, repo)) names.add(repo.name);
    }
  }
}

function addReleaseRepoNames(root: string, names: Set<string>): void {
  const release = readJsonObject(path.join(root, "repos/infra/fleet-registry/dist/fleet-registry-release.json"));
  if (!release || !Array.isArray(release["repos"])) return;
  for (const entry of release["repos"]) {
    if (!isRecord(entry) || entry["lifecycle"] === "retired") continue;
    if (typeof entry["repoId"] === "string" && entry["repoId"].length > 0) names.add(entry["repoId"]);
  }
}

function addGenerationRepoNames(root: string, names: Set<string>): void {
  const gen = readJsonObject(
    path.join(root, "repos/infra/fleet-registry/docs/receipts/current-admitted-generation-v1.json"),
  );
  if (!gen || !Array.isArray(gen["repoIds"])) return;
  for (const repoId of gen["repoIds"]) {
    if (typeof repoId === "string" && repoId.length > 0) names.add(repoId);
  }
}

/** Fleet repo names: local repos/<plane>/<repo> directories plus fleet-registry active/commissioning repo IDs. */
export function fleetRepoNames(root: string): Set<string> {
  const names = new Set<string>();
  addLocalRepoDirNames(path.join(root, "repos"), names);
  addReleaseRepoNames(root, names);
  addGenerationRepoNames(root, names);
  return names;
}

/** Every string target of a runtime entry value; `types` conditions are not runtime. */
function collectRuntimeTargets(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectRuntimeTargets(item, out);
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key !== "types") collectRuntimeTargets(child, out);
    }
  }
}

function runtimeTargetsByField(manifest: Record<string, unknown>): Array<{ field: string; target: string }> {
  const entries: Array<{ field: string; target: string }> = [];
  for (const field of ["exports", "main", "bin"] as const) {
    const targets: string[] = [];
    collectRuntimeTargets(manifest[field], targets);
    for (const target of targets) entries.push({ field, target });
  }
  return entries;
}

/** True when a command segment directly invokes a TS-to-JS compiler/bundler (ignoring `tsc --noEmit`). */
function segmentEmitsTsToJs(segment: string): boolean {
  if (DIRECT_BUNDLER.test(segment)) return true;
  return DIRECT_TSC.test(segment) && !/--noEmit\b/u.test(segment);
}

function commandEmitsTsToJs(command: string): boolean {
  return command.split(/&&|\|\||;/u).some((segment) => segmentEmitsTsToJs(segment));
}

/**
 * True when `scripts.prepare` compiles TypeScript to JavaScript. Avoids false positives on
 * non-TS-emit `build` scripts (such as Code's JSON contract generator) unless the invoked
 * build script itself emits TS/JS/`dist` or the package's runtime `exports`/`main`/`bin` point at `dist/`.
 */
export function prepareEmitsTsToJs(manifest: Record<string, unknown>): boolean {
  const scripts = isRecord(manifest["scripts"]) ? manifest["scripts"] : undefined;
  const prepare = scripts?.["prepare"];
  if (typeof prepare !== "string" || prepare.trim() === "") return false;
  if (commandEmitsTsToJs(prepare)) return true;
  const invokedBuildNames = new Set<string>();
  for (const match of prepare.matchAll(SCRIPT_BUILD_CALL)) {
    if (match[1]) invokedBuildNames.add(match[1]);
  }
  if (invokedBuildNames.size === 0) return false;
  if (runtimeTargetsByField(manifest).some(({ target }) => DIST_TARGET.test(target))) return true;
  for (const scriptName of invokedBuildNames) {
    const targetScript = scripts?.[scriptName];
    if (typeof targetScript !== "string") continue;
    if (commandEmitsTsToJs(targetScript) || DIST_OUTPUT_HINT.test(targetScript)) return true;
  }
  return false;
}

function siblingCandidatesForGitSpec(root: string, spec: string): string[] {
  const repo = /spencer-shadley\/([\w.-]+?)(?:\.git)?(?:#|$)/u.exec(spec)?.[1];
  const sub = /[#&]path:\/?([^&]+)/u.exec(spec)?.[1] ?? "";
  if (!repo || path.isAbsolute(sub) || sub.split(/[\\/]/u).includes("..")) return [];
  const out: string[] = [];
  const reposRoot = path.join(root, "repos");
  if (existsSync(reposRoot)) {
    try {
      for (const plane of readdirSync(reposRoot)) {
        out.push(path.join(reposRoot, plane, repo, sub));
      }
    } catch { /* ignore unreadable repos dir */ }
  }
  out.push(path.join(path.dirname(root), repo, sub));
  return out;
}

/** The consumed package's manifest: installed copy in node_modules, else fleet sibling checkout. Offline. */
function dependencyManifest(
  root: string,
  dir: string,
  name: string,
  spec: string,
): Record<string, unknown> | undefined {
  const candidates = [path.join(dir, "node_modules", name)];
  if (path.resolve(dir) !== path.resolve(root)) {
    candidates.push(path.join(root, "node_modules", name));
  }
  candidates.push(...siblingCandidatesForGitSpec(root, spec));
  for (const candidate of candidates) {
    const parsed = readJsonObject(path.join(candidate, "package.json"));
    if (parsed) return parsed;
  }
  return undefined;
}

export function isInternalBuildKey(key: string, fleet: ReadonlySet<string>): boolean {
  const trimmed = key.trim();
  const at = trimmed.indexOf("@", trimmed.startsWith("@") ? 1 : 0);
  const pkgName = at < 0 ? trimmed : trimmed.slice(0, at);
  return (
    isInternalName(pkgName, fleet) ||
    /github(?:\.com)?[:/]spencer-shadley\//iu.test(trimmed)
  );
}

function hasDocumentedBoundaryClass(manifest: Record<string, unknown>): boolean {
  const raw = manifest["boundaryClass"];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.some((entry) => typeof entry === "string" && BOUNDARY_CLASSES.has(entry));
}

function readWorkspaceBuildsFile(dir: string): WorkspaceBuilds {
  try {
    return parseWorkspaceBuilds(readFileSync(path.join(dir, "pnpm-workspace.yaml"), "utf8"));
  } catch {
    return { allowBuilds: {}, onlyBuiltDependencies: [] };
  }
}

function collectEnabledInternalBuildFindings(
  dir: string,
  manifest: Record<string, unknown>,
  fleet: ReadonlySet<string>,
): Finding[] {
  const pnpm = isRecord(manifest["pnpm"]) ? manifest["pnpm"] : undefined;
  const manifestAllow = pnpm && isRecord(pnpm["allowBuilds"]) ? pnpm["allowBuilds"] : {};
  const manifestOnly =
    pnpm && Array.isArray(pnpm["onlyBuiltDependencies"])
      ? pnpm["onlyBuiltDependencies"].filter((k): k is string => typeof k === "string")
      : [];
  const workspaceBuilds = readWorkspaceBuildsFile(dir);
  const denied = new Set<string>(
    [...Object.entries(manifestAllow), ...Object.entries(workspaceBuilds.allowBuilds)]
      .filter(([, v]) => v === false)
      .map(([k]) => k),
  );
  const enabledKeys = new Set<string>([
    ...Object.entries(manifestAllow).filter(([, v]) => v !== false).map(([k]) => k),
    ...manifestOnly,
    ...Object.entries(workspaceBuilds.allowBuilds).filter(([, v]) => v !== false).map(([k]) => k),
    ...workspaceBuilds.onlyBuiltDependencies,
  ]);
  const findings: Finding[] = [];
  for (const key of enabledKeys) {
    if (!denied.has(key) && isInternalBuildKey(key, fleet)) {
      findings.push({
        code: "internal-build-allowlist",
        severity: "warning",
        field: "allowBuilds",
        spec: key,
        detail: `internal package ${key} has build permission; consume it as source`,
      });
    }
  }
  return findings;
}

function collectPrepareAndDistFindings(
  manifest: Record<string, unknown>,
  fleet: ReadonlySet<string>,
  internal: boolean,
): Finding[] {
  const isInternalPkg =
    internal || (typeof manifest["name"] === "string" && isInternalName(manifest["name"], fleet));
  if (!isInternalPkg || hasDocumentedBoundaryClass(manifest)) return [];
  const findings: Finding[] = [];
  const scripts = isRecord(manifest["scripts"]) ? manifest["scripts"] : undefined;
  const prepare = scripts?.["prepare"];
  if (typeof prepare === "string" && prepareEmitsTsToJs(manifest)) {
    findings.push({
      code: "internal-prepare-dist",
      severity: "warning",
      field: "scripts.prepare",
      spec: prepare,
      detail: `internal package emits through prepare (${prepare}); run TypeScript directly or set boundaryClass`,
    });
  }
  const distEntry = runtimeTargetsByField(manifest).find(({ target }) => DIST_TARGET.test(target));
  if (distEntry) {
    findings.push({
      code: "internal-prepare-dist",
      severity: "warning",
      field: distEntry.field,
      spec: distEntry.target,
      detail: `internal package runtime entry ${distEntry.target} points at dist; export source or set boundaryClass`,
    });
  }
  return findings;
}

function collectRawTsBoundaryFindings(
  root: string,
  dir: string,
  manifest: Record<string, unknown>,
): Finding[] {
  const findings: Finding[] = [];
  for (const field of DEP_FIELDS) {
    const deps = manifest[field];
    if (!isRecord(deps)) continue;
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || !GIT_INSTALL.test(spec)) continue;
      const dependency = dependencyManifest(root, dir, name, spec);
      if (!dependency) continue;
      const rawTs = runtimeTargetsByField(dependency).find(
        ({ target }) => RAW_TS_TARGET.test(target) && !DTS_TARGET.test(target),
      );
      if (rawTs) {
        findings.push({
          code: "raw-ts-at-node_modules-boundary",
          severity: "warning",
          field,
          package: name,
          spec,
          detail: `${name} is installed from ${spec} and exports TypeScript (${rawTs.target}), which Node does not strip under node_modules`,
        });
      }
    }
  }
  return findings;
}

/**
 * ADR ts-direct-runtime-boundaries section 5 warnings for one manifest and its pnpm-workspace.yaml.
 * Every finding carries `severity: "warning"` and never fails the exit code.
 */
export function boundaryFindings(
  root: string,
  dir: string,
  manifest: Record<string, unknown>,
  fleet: ReadonlySet<string>,
  internal = false,
): Finding[] {
  return [
    ...collectPrepareAndDistFindings(manifest, fleet, internal),
    ...collectEnabledInternalBuildFindings(dir, manifest, fleet),
    ...collectRawTsBoundaryFindings(root, dir, manifest),
  ];
}

export function resolveFleetCliInvocation(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): { command: string; prefixArgs: string[] } {
  const override = env["FLEET_CLI"]?.trim();
  if (override) {
    const parts = override.split(/\s+/u).filter(Boolean);
    const command = parts[0] ?? "fleet-cli";
    return { command, prefixArgs: parts.slice(1) };
  }
  if (platform === "win32") {
    return { command: "cmd.exe", prefixArgs: ["/d", "/c", "fleet-cli"] };
  }
  return { command: "fleet-cli", prefixArgs: [] };
}

/** Governed subprocess wrapper matching `{ status, stdout, stderr, error }`. */
export function runFleetCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs = FILING_BUDGET_MS,
): FleetCliResult {
  const { command, prefixArgs } = resolveFleetCliInvocation(env);
  const result = spawnSync(command, [...prefixArgs, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    env,
  });
  const stdout = typeof result.stdout === "string" ? result.stdout : "";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  return {
    status: result.status,
    stdout,
    stderr,
    ...(result.error ? { error: result.error.message } : {}),
  };
}

function toIssueListRows(items: readonly unknown[]): IssueListRow[] {
  const rows: IssueListRow[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    const row: IssueListRow = {};
    if (typeof item["number"] === "number") row.number = item["number"];
    if (typeof item["title"] === "string") row.title = item["title"];
    if (typeof item["state"] === "string") row.state = item["state"];
    rows.push(row);
  }
  return rows;
}

function extractRowsFromParsed(parsed: unknown): IssueListRow[] | undefined {
  if (Array.isArray(parsed)) return toIssueListRows(parsed);
  if (!isRecord(parsed)) return undefined;
  if (parsed["ok"] === false) {
    const errMsg = typeof parsed["error"] === "string" ? parsed["error"] : "issue-list returned ok=false";
    throw new Error(errMsg);
  }
  if (Array.isArray(parsed["data"])) return toIssueListRows(parsed["data"]);
  return undefined;
}

/**
 * Parse `fleet-cli gh issue-list` output (`{ ok, data: [...] }` envelope), tolerant of extra
 * leading/trailing JSON telemetry lines (e.g. `CliWrappersWatchdogCoverageV1`) as well as raw arrays.
 * Throws on error envelopes or unreadable output so an unknown dedupe state never files a duplicate.
 */
export function parseIssueListRows(stdout: string): IssueListRow[] {
  const trimmed = stdout.trim();
  if (trimmed === "") throw new Error("empty issue-list output");
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const rows = extractRowsFromParsed(parsed);
    if (rows !== undefined) return rows;
  } catch (error) {
    if (error instanceof Error && !(error instanceof SyntaxError)) throw error;
  }
  for (const rawLine of trimmed.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith("{") && !line.startsWith("[")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const rows = extractRowsFromParsed(parsed);
    if (rows !== undefined) return rows;
  }
  throw new Error("issue-list output had no issue rows");
}

function formatFleetCliFailure(result: FleetCliResult): string {
  const detail = result.error ?? (result.stderr.trim() || result.stdout.trim() || `exit ${String(result.status)}`);
  return detail.slice(-200).split(/\r?\n/u, 1)[0] ?? detail;
}

function repoNameForFile(root: string, file: string): string {
  const reposRoot = path.join(root, "repos");
  const relParts = path.relative(root, file).split(/[\\/]/u);
  if (relParts[0] !== "repos") return "code";
  const resolved = resolveRepoDir(file, reposRoot);
  if (existsSync(path.join(resolved, ".git")) && resolved !== reposRoot && resolved !== root) {
    return path.basename(resolved);
  }
  if (
    relParts[1] === "fetchbranch" &&
    (relParts[2] === "products" || relParts[2] === "shared") &&
    relParts.length > 4 &&
    relParts[3]
  ) {
    return relParts[3];
  }
  return relParts.length > 3 && relParts[2] ? relParts[2] : "code";
}

function groupBoundaryFindings(
  root: string,
  findings: ReadonlyArray<FileFinding>,
): Map<string, { repo: string; rows: string[] }> {
  const groups = new Map<string, { repo: string; rows: string[] }>();
  for (const f of findings) {
    if (!BOUNDARY_CODES.has(f.code)) continue;
    const parts = path.relative(root, f.file).split(/[\\/]/u);
    const repo = repoNameForFile(root, f.file);
    const key = `ts-direct:${f.code}:${repo}`;
    const group = groups.get(key) ?? { repo, rows: [] };
    group.rows.push(`- \`${parts.join("/")}\`: ${f.detail}`);
    groups.set(key, group);
  }
  return groups;
}

function fileOneBoundaryGroup(
  key: string,
  group: { repo: string; rows: string[] },
  run: FleetCliRunner,
  env: NodeJS.ProcessEnv,
  remainingMs: () => number,
): "filed" | "existing" | "budget-exhausted" {
  const listBudget = remainingMs();
  if (listBudget <= 0) return "budget-exhausted";
  const target = `spencer-shadley/${group.repo}`;
  const listed = run(
    [
      "gh",
      "issue-list",
      "--repo",
      target,
      "--state",
      "open",
      "--live",
      "--limit",
      "30",
      "--json",
      "number,title,state",
      "--search",
      `"${key}" in:title`,
    ],
    env,
    listBudget,
  );
  if (listed.status !== 0 || listed.error !== undefined) {
    throw new Error(formatFleetCliFailure(listed));
  }
  const rows = parseIssueListRows(listed.stdout);
  const alreadyOpen = rows.some(
    (r) =>
      typeof r.title === "string" &&
      r.title.startsWith(`${key}:`) &&
      (r.state ?? "").toUpperCase() === "OPEN",
  );
  if (alreadyOpen) return "existing";
  const createBudget = remainingMs();
  if (createBudget <= 0) return "budget-exhausted";
  const dir = mkdtempSync(path.join(tmpdir(), "ts-direct-issue-"));
  try {
    const bodyPath = path.join(dir, "body.md");
    writeFileSync(
      bodyPath,
      `Warn-only finding from check-dependency-range-policy (ADR ts-direct-runtime-boundaries §5, spencer-shadley/code#18402). Nothing is blocked.\n\n${group.rows.join("\n")}\n`,
      "utf8",
    );
    const createArgs = [
      "gh",
      "issue-create",
      "--repo",
      target,
      "--title",
      `${key}: ADR ts-direct boundary finding`,
      "--body-file",
      bodyPath,
      ...(CATCHALL_REPOS.has(target)
        ? ["--allow-catchall-repo", "--justification", CATCHALL_JUSTIFICATION]
        : []),
    ];
    const made = run(createArgs, env, createBudget);
    if (made.status !== 0 || made.error !== undefined) {
      throw new Error(formatFleetCliFailure(made));
    }
    return "filed";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function rotateEntries<T>(entries: readonly T[], startOffset: number | undefined): T[] {
  if (entries.length === 0) return [];
  const rawOffset =
    startOffset !== undefined ? startOffset : Math.floor(Math.random() * entries.length);
  const offset = ((rawOffset % entries.length) + entries.length) % entries.length;
  return [...entries.slice(offset), ...entries.slice(0, offset)];
}

function tryFileBoundaryGroup(
  key: string,
  group: { repo: string; rows: string[] },
  run: FleetCliRunner,
  env: NodeJS.ProcessEnv,
  remainingMs: () => number,
): { outcome: "filed" | "existing" | "budget-exhausted" | "error"; logLine?: string } {
  try {
    const outcome = fileOneBoundaryGroup(key, group, run, env, remainingMs);
    return outcome === "filed" ? { outcome, logLine: `filed ${key}` } : { outcome };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const msg = raw.split(/\r?\n/u, 1)[0] ?? "";
    return { outcome: "error", logLine: `could not file ${key}: ${msg}` };
  }
}

/**
 * One open issue per fleet repo and ADR code, keyed by title. Never throws: filing is warn-only
 * and every subprocess call is bounded inside the remaining 15s filing budget.
 */
export function fileBoundaryIssues(
  root: string,
  findings: ReadonlyArray<FileFinding>,
  run: FleetCliRunner = runFleetCli,
  options: FileBoundaryIssuesOptions = {},
): string[] {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const budgetMs = options.budgetMs ?? FILING_BUDGET_MS;
  const maxIssues = options.maxIssues ?? MAX_ISSUES_PER_RUN;
  const rotated = rotateEntries([...groupBoundaryFindings(root, findings)], options.startOffset);
  if (rotated.length === 0) return [];
  const started = now();
  const remainingMs = (): number => Math.max(0, Math.floor(budgetMs - (now() - started)));
  const log: string[] = [];
  let created = 0;
  for (const [key, group] of rotated) {
    if (created >= maxIssues || remainingMs() <= 0) break;
    const step = tryFileBoundaryGroup(key, group, run, env, remainingMs);
    if (step.outcome === "budget-exhausted") break;
    if (step.outcome === "filed") created += 1;
    if (step.logLine) log.push(step.logLine);
  }
  return log;
}

export function evaluateRoot(root: string, policyPath?: string): Finding[] {
  const rawManifest: unknown = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  if (!isRecord(rawManifest)) throw new Error("package.json must be a JSON object");
  const pPath = policyPath ?? path.join(root, "contracts/toolchain/dependency-range-policy.v1.json");
  const policy = existsSync(pPath) ? parsePolicyObject(JSON.parse(readFileSync(pPath, "utf8"))) : { exactPins: [] };
  const rc = path.join(root, ".npmrc");
  const declaration = typeof rawManifest["packageManager"] === "string" ? rawManifest["packageManager"] : undefined;
  const fleet = fleetRepoNames(root);
  const findings = evaluate(
    rawManifest,
    policy,
    existsSync(rc) ? readFileSync(rc, "utf8") : undefined,
    fleet,
    declaration,
  );
  const workspace = path.join(root, "pnpm-workspace.yaml");
  if (existsSync(workspace)) {
    findings.push(
      ...commitKeyedBuildFindings(
        workspaceBuildKeys(readFileSync(workspace, "utf8")),
        "pnpm-workspace.yaml",
      ),
    );
  }
  findings.push(...boundaryFindings(root, root, rawManifest, fleet));
  return findings;
}

/** Offline archive predicate backed by fleet-registry metadata (fast by default). */
export function registryArchived(root: string): (repoDir: string) => boolean {
  const archivedIds = new Set<string>();
  const release = readJsonObject(path.join(root, "repos/infra/fleet-registry/dist/fleet-registry-release.json"));
  if (release && Array.isArray(release["repos"])) {
    for (const entry of release["repos"]) {
      if (!isRecord(entry) || typeof entry["repoId"] !== "string") continue;
      const gh = isRecord(entry["github"]) ? entry["github"] : undefined;
      if (entry["lifecycle"] === "retired" || entry["lifecycle"] === "archived" || gh?.["archived"] === true) {
        archivedIds.add(entry["repoId"]);
      }
    }
  }
  return (repoDir: string): boolean => archivedIds.has(path.basename(repoDir));
}

/** Opt-in GitHub archived probe via read-only dry-run push; failed probe keeps the finding. */
export function githubArchived(repoDir: string): boolean {
  let dir = "";
  try {
    dir = mkdtempSync(path.join(tmpdir(), "no-pins-"));
    const out = path.join(dir, "probe.txt");
    const fd = openSync(out, "w");
    try {
      spawnSync(
        "git",
        ["-C", repoDir, "-c", "core.hooksPath=NUL", "push", "--dry-run", "origin", "HEAD:refs/heads/no-pins-probe"],
        {
          stdio: ["ignore", fd, fd],
          timeout: PROBE_TIMEOUT_MS,
          windowsHide: true,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
        },
      );
    } finally {
      closeSync(fd);
    }
    return /repository was archived/iu.test(readFileSync(out, "utf8"));
  } catch {
    return false;
  } finally {
    if (dir !== "") {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch { /* a failed probe keeps the finding */ }
    }
  }
}

function mapFleetFinding(finding: Finding): Finding | undefined {
  if (finding.code === "exact-pin-no-reason") {
    return {
      ...finding,
      code: "exact-external-pin",
      severity: "warning",
      detail: `exact external pin ${finding.package ?? ""}@${finding.spec ?? ""}; declare a ^ or ~ range and let the lockfile resolve, see no-pins (code#7739)`,
    };
  }
  if (
    finding.code === "git-ref-pin" ||
    finding.code === "internal-version-pin" ||
    finding.code === "exact-package-manager-pin" ||
    finding.severity === "warning"
  ) {
    return finding;
  }
  return undefined;
}

function resolveRepoDir(file: string, reposRoot: string): string {
  let repoDir = path.dirname(file);
  while (
    !existsSync(path.join(repoDir, ".git")) &&
    repoDir.startsWith(reposRoot) &&
    path.dirname(repoDir) !== repoDir &&
    repoDir !== reposRoot
  ) {
    repoDir = path.dirname(repoDir);
  }
  return existsSync(path.join(repoDir, ".git")) ? repoDir : path.dirname(file);
}

interface FleetScanState {
  root: string;
  reposRoot: string;
  fleet: Set<string>;
  corepackPackageManager: string | undefined;
  findings: FileFinding[];
  visitedRealDirs: Set<string>;
  seenRepos: Set<string>;
  archived: Map<string, boolean>;
  isArchived: (repoDir: string) => boolean;
  scannedManifests: number;
}

function isRepoArchived(state: FleetScanState, repoDir: string): boolean {
  const cached = state.archived.get(repoDir);
  if (cached !== undefined) return cached;
  const computed = state.isArchived(repoDir);
  state.archived.set(repoDir, computed);
  return computed;
}

function scanFleetPackageFile(state: FleetScanState, file: string): void {
  state.scannedManifests += 1;
  const repoDir = resolveRepoDir(file, state.reposRoot);
  try {
    state.seenRepos.add(realpathSync(repoDir));
  } catch {
    state.seenRepos.add(repoDir);
  }
  const manifest = readJsonObject(file);
  if (!manifest) {
    state.findings.push({ code: "unreadable-manifest", detail: "package.json is not valid JSON", file });
    return;
  }
  for (const f of evaluate(manifest, { exactPins: [] }, undefined, state.fleet, state.corepackPackageManager)) {
    const reported = mapFleetFinding(f);
    if (reported && !isRepoArchived(state, repoDir)) state.findings.push({ ...reported, file });
  }
  const boundary = boundaryFindings(state.root, path.dirname(file), manifest, state.fleet, true);
  if (boundary.length > 0 && !isRepoArchived(state, repoDir)) {
    for (const f of boundary) state.findings.push({ ...f, file });
  }
}

function scanFleetWorkspaceFile(state: FleetScanState, file: string): void {
  let yaml: string;
  try {
    yaml = readFileSync(file, "utf8");
  } catch {
    return;
  }
  const commitKeyed = commitKeyedBuildFindings(workspaceBuildKeys(yaml), "pnpm-workspace.yaml");
  if (commitKeyed.length > 0 && !isRepoArchived(state, resolveRepoDir(file, state.reposRoot))) {
    for (const f of commitKeyed) state.findings.push({ ...f, file });
  }
}

function walkFleetDir(state: FleetScanState, dir: string): void {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return;
  }
  if (state.visitedRealDirs.has(real)) return;
  state.visitedRealDirs.add(real);
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (isDirEntry(dir, entry)) {
      if (!shouldSkipDir(entry.name)) walkFleetDir(state, path.join(dir, entry.name));
    } else if (entry.name === "pnpm-workspace.yaml") {
      scanFleetWorkspaceFile(state, path.join(dir, entry.name));
    } else if (entry.name === "package.json") {
      scanFleetPackageFile(state, path.join(dir, entry.name));
    }
  }
}

/** Every package.json under repos/, traversed through symlinks/junctions with cycle guard and §43 empty-scan check. */
export function scanFleetReport(
  root: string,
  isArchived: (repoDir: string) => boolean = () => false,
): ScanFleetReport {
  const rootManifest = readJsonObject(path.join(root, "package.json"));
  const corepackPackageManager =
    typeof rootManifest?.["packageManager"] === "string" ? rootManifest["packageManager"] : undefined;
  const state: FleetScanState = {
    root,
    reposRoot: path.join(root, "repos"),
    fleet: fleetRepoNames(root),
    corepackPackageManager,
    findings: [],
    visitedRealDirs: new Set(),
    seenRepos: new Set(),
    archived: new Map(),
    isArchived,
    scannedManifests: 0,
  };
  walkFleetDir(state, state.reposRoot);
  if (state.seenRepos.size === 0) {
    state.findings.push({
      code: "zero-repos-scanned",
      detail: "zero repositories with package.json were scanned (check repos/ and symlink traversal)",
      file: state.reposRoot,
    });
  }
  return {
    findings: state.findings,
    scannedRepos: state.seenRepos.size,
    scannedManifests: state.scannedManifests,
  };
}

/** Fleet findings without the coverage counters. */
export function scanFleet(
  root: string,
  isArchived: (repoDir: string) => boolean = () => false,
): FileFinding[] {
  return scanFleetReport(root, isArchived).findings;
}

function skipJsComment(source: string, index: number): number | null {
  if (source[index] !== "/") return null;
  if (source[index + 1] === "/") {
    const nl = source.indexOf("\n", index + 2);
    return nl < 0 ? source.length : nl + 1;
  }
  if (source[index + 1] === "*") {
    const end = source.indexOf("*/", index + 2);
    return end < 0 ? source.length : end + 2;
  }
  return null;
}

function readJsStringLiteral(source: string, start: number): { value: string | null; nextIndex: number } {
  const quote = source[start];
  let j = start + 1;
  while (j < source.length) {
    if (source[j] === "\\") {
      j += 2;
      continue;
    }
    if (source[j] === quote) break;
    j += 1;
  }
  const literal = source.slice(start, j + 1);
  try {
    const inner = literal.slice(1, -1).replaceAll(String.raw`\'`, "'");
    const jsonLiteral = quote === '"' ? `"${inner}"` : `"${inner.replaceAll('"', String.raw`\"`)}"`;
    const parsed: unknown = JSON.parse(jsonLiteral);
    return { value: typeof parsed === "string" && parsed.length > 0 ? parsed : null, nextIndex: j + 1 };
  } catch {
    return { value: null, nextIndex: j + 1 };
  }
}

function readPatternLiteral(source: string, index: number): { value: string | null; nextIndex: number } {
  const ch = source[index];
  if (ch === '"' || ch === "'") return readJsStringLiteral(source, index);
  const literal = /^\/((?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\[\r\n])+)\/(?:iu?|ui?)?/u.exec(source.slice(index));
  return { value: literal?.[1] ?? null, nextIndex: index + (literal?.[0].length ?? 0) };
}

/**
 * Extract `export const NO_PINS_MECHANISM_PATTERNS = [...]` string or regexp literals directly from Code's
 * retirement-registry-data.ts without importing or duplicating Code's fleet-law list.
 */
export function extractNoPinsMechanismPatterns(source: string): string[] {
  const decl = /export\s+const\s+NO_PINS_MECHANISM_PATTERNS\b[^=]*=\s*\[/u.exec(source);
  if (!decl) return [];
  let i = decl.index + decl[0].length;
  const patterns: string[] = [];
  let expectValue = true;
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (ch === "]") return patterns;
    const afterComment = skipJsComment(source, i);
    if (afterComment !== null || /\s/u.test(ch)) {
      i = afterComment ?? i + 1;
      continue;
    }
    if (!expectValue) {
      if (ch !== ",") return [];
      expectValue = true;
      i += 1;
      continue;
    }
    const token = readPatternLiteral(source, i);
    if (!token.value) return [];
    patterns.push(token.value);
    i = token.nextIndex;
    expectValue = false;
  }
  return [];
}

function afterCharacterClass(source: string, index: number): number {
  while (index < source.length && source[index] !== "]") {
    index += source[index] === "\\" ? 2 : 1;
  }
  return index + 1;
}

/** Extract plain literal substrings (length >= 6) from a regex source without backtracking. */
function literalNeedlesFromRegex(source: string): string[] {
  const out: string[] = [];
  let current = "";
  let i = 0;
  const flush = (): void => {
    if (current.length >= 6) out.push(current);
    current = "";
  };
  while (i < source.length) {
    const ch = source[i] ?? "";
    if (ch === "\\") {
      flush();
      i += 2;
      continue;
    }
    if (ch === "[") {
      flush();
      i = afterCharacterClass(source, i + 1);
      continue;
    }
    if ("()|+*?{}".includes(ch)) {
      flush();
      // Group prefixes are syntax, including the colon before the first alternative.
      i += ["(?:", "(?=", "(?!"].includes(source.slice(i, i + 3)) ? 3 : 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  flush();
  return out;
}

function mechanismNeedles(patterns: readonly string[]): string[] {
  const needles = new Set<string>();
  for (const source of patterns) {
    for (const part of literalNeedlesFromRegex(source)) needles.add(part);
  }
  return [...needles];
}

function collectMechanismMatches(stdout: string, regexes: readonly RegExp[]): Finding[] {
  const findings: Finding[] = [];
  for (const row of stdout.split(/\r?\n/u)) {
    if (!row) continue;
    const match = /^([^:]+):(\d+):(.*)$/u.exec(row);
    if (!match) continue;
    const file = match[1] ?? "";
    if (!file || file.startsWith("repos/") || MECHANISM_SCAN_EXEMPT.includes(file)) continue;
    const text = match[3] ?? "";
    if (regexes.every((re) => !re.test(text))) continue;
    findings.push({
      code: "no-pins-mechanism",
      field: `${file}:${match[2] ?? ""}`,
      detail: `no-pins mechanism at ${file}:${match[2] ?? ""}`,
    });
    if (findings.length >= 40) break;
  }
  return findings;
}

/** Failing scan of a Code root for no-pins mechanisms declared in its retirement-registry-data.ts. */
export function scanNoPinsMechanisms(root: string): Finding[] {
  const registryPath = path.join(root, "tools/checks/repo/integrity/meta/retirement-registry-data.ts");
  if (!existsSync(registryPath)) return [];
  let regexes: RegExp[];
  try {
    const patterns = extractNoPinsMechanismPatterns(readFileSync(registryPath, "utf8"));
    if (!patterns.length) throw new Error("missing patterns");
    regexes = patterns.map((pattern) => new RegExp(pattern, "iu"));
  } catch {
    return [{ code: "no-pins-mechanism-unreadable", detail: `could not read or parse ${registryPath}` }];
  }
  const needles = mechanismNeedles(regexes.map((re) => re.source));
  if (!needles.length) return [{ code: "no-pins-mechanism-unreadable", detail: `no searchable patterns in ${registryPath}` }];
  const args = ["-C", root, "grep", "-n", "-I", "-i", "-F", "--full-name"];
  for (const needle of needles) args.push("-e", needle);
  args.push("--", ".", ":(exclude)repos/**", ...MECHANISM_SCAN_EXEMPT.map((file) => `:(exclude)${file}`));
  const listed = spawnSync("git", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (listed.error || (listed.status !== 0 && listed.status !== 1)) {
    return [
      {
        code: "no-pins-mechanism-unreadable",
        detail: `git grep failed (${String(listed.status ?? listed.error?.message ?? "error")}); the no-pins mechanism scan could not run`,
      },
    ];
  }
  if (listed.status === 1 || !listed.stdout) return [];
  return collectMechanismMatches(listed.stdout, regexes);
}

interface CliFlags {
  root: string;
  json: boolean;
  allRepos: boolean;
  checkArchived: boolean;
  fileIssues: boolean;
}

function parseCliFlags(argv: readonly string[]): CliFlags {
  let root = process.cwd();
  let json = false;
  let allRepos = false;
  let checkArchived = false;
  let fileIssues = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      i += 1;
      root = path.resolve(argv[i] ?? ".");
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--all-repos") {
      allRepos = true;
    } else if (arg === "--check-archived") {
      checkArchived = true;
    } else if (arg === "--file-issues") {
      fileIssues = true;
    }
  }
  return { root, json, allRepos, checkArchived, fileIssues };
}

function isFileFinding(finding: Finding | FileFinding): finding is FileFinding {
  return "file" in finding && typeof finding.file === "string";
}

function appendRootBoundaryFindings(root: string, findings: Array<Finding | FileFinding>): void {
  const rootFile = path.join(root, "package.json");
  const manifest = readJsonObject(rootFile);
  if (!manifest) return;
  for (const f of boundaryFindings(root, root, manifest, fleetRepoNames(root))) {
    findings.push({ ...f, file: rootFile });
  }
}

function renderCliOutput(
  flags: CliFlags,
  report: ScanFleetReport | null,
  errors: readonly (Finding | FileFinding)[],
  warnings: readonly (Finding | FileFinding)[],
): void {
  if (flags.json) {
    const output = {
      root: flags.root,
      ...report,
      findings: errors,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return;
  }
  const failed = errors.length > 0;
  // Print fatal errors before warnings so truncated canary logs surface the blocking failure first.
  for (const f of [...errors, ...warnings]) {
    const prefix = f.severity ? "warning: " : "";
    const fileTag = isFileFinding(f) ? `[${f.file}] ` : "";
    process.stderr.write(`dependency-range-policy: ${prefix}${f.code}: ${fileTag}${f.detail}\n`);
  }
  const coverage = report
    ? ` (scannedRepos=${String(report.scannedRepos)}, scannedManifests=${String(report.scannedManifests)})`
    : "";
  if (report || !failed) {
    const status = failed ? "failed" : warnings.length > 0 ? "warnings" : "ok";
    process.stdout.write(`dependency-range-policy: ${status}${coverage}\n`);
  }
}

function collectCliFindings(flags: CliFlags): {
  report: ScanFleetReport | null;
  findings: Array<Finding | FileFinding>;
} {
  const archiveCheck = flags.checkArchived
    ? (d: string) => registryArchived(flags.root)(d) || githubArchived(d)
    : registryArchived(flags.root);
  const report = flags.allRepos ? scanFleetReport(flags.root, archiveCheck) : null;
  const findings: Array<Finding | FileFinding> = [
    ...(report ? report.findings : evaluateRoot(flags.root)),
    ...scanNoPinsMechanisms(flags.root),
  ];
  if (report) appendRootBoundaryFindings(flags.root, findings);
  return { report, findings };
}

export function main(argv: readonly string[]): number {
  const flags = parseCliFlags(argv);
  const { report, findings } = collectCliFindings(flags);
  if (report && flags.fileIssues) {
    for (const line of fileBoundaryIssues(flags.root, findings.filter(isFileFinding))) {
      process.stderr.write(`dependency-range-policy: ${line}\n`);
    }
  }
  const errors = findings.filter((f) => f.severity !== "warning");
  const warnings = findings.filter((f) => f.severity === "warning");
  renderCliOutput(flags, report, errors, warnings);
  return errors.length > 0 ? 1 : 0;
}

const invokedPath = process.argv[1];
const invokedAsMain =
  invokedPath !== undefined &&
  (path.resolve(invokedPath) === fileURLToPath(import.meta.url) ||
    pathToFileURL(path.resolve(invokedPath)).href === import.meta.url);

if (invokedAsMain) {
  process.exitCode = main(process.argv.slice(2));
}
