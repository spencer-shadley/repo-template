/**
 * SKILL.md integrity gate for consumer checkouts.
 *
 * Tracked skills/.../SKILL.md (and .claude/skills, .agents/skills when tracked) must:
 *   (1) begin with YAML frontmatter (`---`)
 *   (2) not begin with a script prefix (`#!/` or `import `)
 *   (3) not contain a late second frontmatter-shaped `name:` after substantial non-doc code
 *   (4) not contain a host-specific / Grok-only constitution injection (model-agnostic SSOT)
 *
 * Run with `fleet-check-skill-md-integrity --root <checkout>`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export const SKILL_MD_INTEGRITY_SCHEMA = "SkillMdIntegrityConformanceV1";

/** Non-doc code lines between first body and a second frontmatter-shaped `name:` before fail. */
export const LATE_SECOND_NAME_NON_DOC_THRESHOLD = 40;

const SKILL_MD_PATHSPECS = Object.freeze([
  "skills/**/SKILL.md",
  ".claude/skills/**/SKILL.md",
  ".agents/skills/**/SKILL.md",
]);

const NAME_LINE = /^name:\s+\S/;
const FRONTMATTER_LINE = /^---\s*$/;

/**
 * Grok-host injection landed by #1599. Forbidden in tracked skills: AGENTS.md is
 * always-on at the workspace root; skills must not teach a Windows/Grok-only path.
 */
export const FORBIDDEN_GROK_CONSTITUTION_REMINDER =
  String.raw`Make sure you've read the agents constitution at C:\code\AGENTS.md before proceeding.`;

export type SkillMdIntegrityCode =
  | "missing_yaml_frontmatter_prefix"
  | "script_body_prefix"
  | "late_second_name_frontmatter"
  | "host_specific_skill_injection";

export interface SkillMdIntegrityViolation {
  code: SkillMdIntegrityCode;
  path: string;
  message: string;
  detail?: Record<string, number | string>;
}

/** Lines that look like executable/source text rather than skill prose. */
export function isNonDocCodeLine(line: string): boolean {
  const trimmed = line.trimStart();
  if (!trimmed) return false;
  if (/^#{1,6}\s/.test(trimmed)) return false;
  if (/^[-*+]\s/.test(trimmed)) return false;
  if (/^\d+\.\s/.test(trimmed)) return false;
  if (trimmed.startsWith('>')) return false;
  if (trimmed.startsWith('```')) return false;
  if (trimmed.startsWith('<!--')) return false;
  if (/^\|/.test(trimmed)) return false;
  return (
    /^(#!\/|import\s|export\s|const\s|let\s|var\s|function\s|async\s+function\s|class\s|type\s|interface\s|enum\s|from\s["']|require\s*\(|module\.exports\b)/.test(
      trimmed,
    ) ||
    /^\/\//.test(trimmed) ||
    /^[{};)]$/.test(trimmed) ||
    (/^\s*(return|await|throw|yield)\b/.test(trimmed) && /[;=(){}]/.test(trimmed))
  );
}

function collectUnfencedNameLineIndexes(lines: string[]): number[] {
  const indexes: number[] = [];
  let inFence = false;
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (NAME_LINE.test(line)) indexes.push(index);
  }
  return indexes;
}

function isFrontmatterShapedName(lines: string[], nameIndex: number): boolean {
  const start = Math.max(0, nameIndex - 5);
  for (let index = start; index < nameIndex; index++) {
    if (FRONTMATTER_LINE.test(lines[index] ?? "")) return true;
  }
  return false;
}

function firstFrontmatterCloseIndex(lines: string[]): number {
  if (!FRONTMATTER_LINE.test(lines[0] ?? "")) return -1;
  for (let index = 1; index < lines.length; index++) {
    if (FRONTMATTER_LINE.test(lines[index] ?? "")) return index;
  }
  return -1;
}

/**
 * Pure content analyzer — used by the repo check and by selfcheck fixtures.
 */
export function analyzeSkillMdContent(
  content: string,
  relativePath = "SKILL.md",
): SkillMdIntegrityViolation[] {
  const text = content.replace(/^\u{FEFF}/u, "");
  const lines = text.split(/\r?\n/);
  const violations: SkillMdIntegrityViolation[] = [];

  if (!text.startsWith("---")) {
    violations.push({
      code: "missing_yaml_frontmatter_prefix",
      path: relativePath,
      message: `${relativePath} must begin with YAML frontmatter ('---')`,
    });
  }

  const firstLine = lines[0] ?? "";
  if (firstLine.startsWith("#!/") || firstLine.startsWith("import ")) {
    violations.push({
      code: "script_body_prefix",
      path: relativePath,
      message: `${relativePath} begins with a script prefix ('#!/' or 'import ') — likely script-body concat`,
    });
  }

  const firstClose = firstFrontmatterCloseIndex(lines);
  const nameIndexes = collectUnfencedNameLineIndexes(lines);
  const secondCandidates = nameIndexes.filter(
    (index, position) =>
      position >= 1 &&
      index > (Math.max(firstClose, 0)) &&
      isFrontmatterShapedName(lines, index),
  );

  for (const second of secondCandidates) {
    const scanStart = firstClose >= 0 ? firstClose + 1 : 0;
    let nonDocument = 0;
    for (let index = scanStart; index < second; index++) {
      if (isNonDocCodeLine(lines[index] ?? "")) nonDocument += 1;
    }
    if (nonDocument > LATE_SECOND_NAME_NON_DOC_THRESHOLD) {
      violations.push({
        code: "late_second_name_frontmatter",
        path: relativePath,
        message:
          `${relativePath} has a late second frontmatter-shaped 'name:' after ${String(nonDocument)} non-doc code lines ` +
          `(threshold ${String(LATE_SECOND_NAME_NON_DOC_THRESHOLD)})`,
        detail: {
          secondNameLine: second + 1,
          nonDocCodeLines: nonDocument,
          threshold: LATE_SECOND_NAME_NON_DOC_THRESHOLD,
        },
      });
      break;
    }
  }

  if (text.includes(FORBIDDEN_GROK_CONSTITUTION_REMINDER)) {
    violations.push({
      code: "host_specific_skill_injection",
      path: relativePath,
      message:
        `${relativePath} contains a Grok-host constitution injection; skills are model-agnostic ` +
        String.raw`and must not require C:\code\AGENTS.md. Read workspace-root AGENTS.md instead.`,
    });
  }

  return violations;
}

export function listTrackedSkillMdPaths(
  repoRoot: string,
  gitLsFiles?: (arguments_: string[], cwd: string) => string,
): string[] {
  const runner =
    gitLsFiles ??
    ((arguments_, cwd) =>
      execFileSync("git", ["ls-files", ...arguments_], {
        cwd,
        encoding: "utf8",
        windowsHide: true,
      }));
  const output = runner(["-z", "--", ...SKILL_MD_PATHSPECS], path.resolve(repoRoot));
  return output
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.replaceAll("\\", "/"))
    .toSorted((a, b) => a.localeCompare(b));
}

export function checkSkillMdIntegrity({
  repoRoot,
  readText = (absolutePath: string) => readFileSync(absolutePath, "utf8"),
  gitLsFiles,
}: {
  repoRoot: string;
  readText?: (absolutePath: string) => string;
  gitLsFiles?: (arguments_: string[], cwd: string) => string;
}) {
  const root = path.resolve(repoRoot);
  const paths = listTrackedSkillMdPaths(root, gitLsFiles);
  const violations: SkillMdIntegrityViolation[] = [];
  for (const relativePath of paths) {
    const absolute = path.join(root, relativePath);
    const content = readText(absolute);
    violations.push(...analyzeSkillMdContent(content, relativePath));
  }
  return {
    schema: SKILL_MD_INTEGRITY_SCHEMA,
    status: violations.length === 0 ? ("pass" as const) : ("fail" as const),
    checkedCount: paths.length,
    violations,
  };
}

/** Throws when any tracked SKILL.md fails integrity (for check-skill-sync callers). */
export function assertSkillMdIntegrity(repoRoot: string): void {
  const result = checkSkillMdIntegrity({ repoRoot });
  if (result.status === "pass") return;
  const summary = result.violations.map((v) => `  - [${v.code}] ${v.message}`).join("\n");
  throw new Error(
    `SKILL.md integrity failed (${String(result.violations.length)} violation(s) across ${String(result.checkedCount)} file(s)):\n${summary}`,
  );
}
