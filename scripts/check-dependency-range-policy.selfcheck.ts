#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  boundaryFindings,
  evaluate,
  evaluateRoot,
  extractNoPinsMechanismPatterns,
  fileBoundaryIssues,
  fleetRepoNames,
  isCommitKeyedBuildKey,
  isExactSpec,
  isGitRefPin,
  isInternalName,
  isInternalVersionPin,
  parseIssueListRows,
  parseWorkspaceBuilds,
  prepareEmitsTsToJs,
  resolveFleetCliInvocation,
  scanFleet,
  scanFleetReport,
  scanNoPinsMechanisms,
  workspaceBuildKeys,
  type FleetCliResult,
  type FleetCliRunner,
} from "./check-dependency-range-policy.ts";

interface CliFindingEntry {
  code: string;
  field?: string;
  file?: string;
  severity?: string;
}

interface ParsedCliReport {
  findings: CliFindingEntry[];
  warnings: CliFindingEntry[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "check-dependency-range-policy.ts");
const fx = (name: string): string => path.join(here, "fixtures/dependency-range-policy", name);
const codes = (name: string): string[] =>
  evaluateRoot(fx(name))
    .map((f) => f.code)
    .toSorted((a, b) => a.localeCompare(b));

const invokeCli = (dir: string, ...flags: string[]) =>
  spawnSync(process.execPath, ["--experimental-strip-types", cli, "--root", dir, ...flags], {
    encoding: "utf8",
    windowsHide: true,
  });

const runStatus = (root: string, extra: readonly string[] = []): number | null =>
  invokeCli(root, "--json", ...extra).status;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toFindingEntries(raw: unknown): CliFindingEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CliFindingEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item["code"] !== "string") continue;
    const entry: CliFindingEntry = { code: item["code"] };
    if (typeof item["field"] === "string") entry.field = item["field"];
    if (typeof item["file"] === "string") entry.file = item["file"];
    if (typeof item["severity"] === "string") entry.severity = item["severity"];
    out.push(entry);
  }
  return out;
}

function parseReportJson(stdout: string): ParsedCliReport {
  const parsed: unknown = JSON.parse(stdout);
  assert.ok(isRecord(parsed), "CLI --json output must be an object");
  return {
    findings: toFindingEntries(parsed["findings"]),
    warnings: toFindingEntries(parsed["warnings"]),
  };
}

function testCorePolicyPredicates(): void {
  assert.deepEqual(codes("compliant"), []);
  assert.deepEqual(codes("exact-no-reason"), ["exact-pin-no-reason"]);
  assert.deepEqual(codes("allowlist-empty-reason"), ["allowlist-empty-reason"]);
  assert.deepEqual(codes("stale-allowlist"), ["stale-allowlist"]);
  assert.deepEqual(codes("save-exact-npmrc"), ["save-exact-npmrc"]);
  assert.deepEqual(codes("git-ref-pin"), ["git-ref-pin", "git-ref-pin"]);
  for (const s of [
    "github:o/r#abc1234",
    "github:o/r#68ad0ae5983a6feddb5c374034d24a121217b20d&path:p",
    "git+https://github.com/o/r.git#v1.2.3",
    "github:o/r#1.2.3",
    "github:o/r#path:p&abc1234",
    "o/r#abc1234",
    "https://github.com/o/r.git#abc1234",
    "git@github.com:o/r.git#v1.2.3",
  ]) {
    assert.equal(isGitRefPin(s), true, s);
  }
  for (const s of [
    "github:o/r",
    "github:o/r#master",
    "github:o/r#path:packages/x",
    "git+https://github.com/o/r.git",
    "^1.2.3",
    "github:o/r#abc",
  ]) {
    assert.equal(isGitRefPin(s), false, s);
  }
  assert.deepEqual(
    scanFleet(fx("fleet")).map((f) => path.basename(path.dirname(f.file))),
    ["pinned"],
  );
  assert.deepEqual(
    scanFleet(fx("fleet"), (d) => d.endsWith("pinned")),
    [],
    "archived repos are skipped",
  );
  assert.deepEqual(codes("internal-version-pin"), ["internal-version-pin", "internal-version-pin"]);
  for (const s of ["^1.2.3", "1.0.0", "~2", ">=1", "npm:x@1"]) {
    assert.equal(isInternalVersionPin(s), true, s);
  }
  for (const s of ["github:o/r", "github:o/r#master", "workspace:*", "file:../x", "latest", "*", "o/r"]) {
    assert.equal(isInternalVersionPin(s), false, s);
  }
  assert.equal(isInternalName("@spencer-shadley/x"), true);
  assert.equal(isInternalName("@model-gateway/contracts", new Set(["model-gateway"])), true);
  assert.equal(isInternalName("ajv", new Set(["model-gateway"])), false);
  assert.deepEqual(codes("override-exact"), ["exact-pin-no-reason"]);
  for (const s of ["1.2.3", "=1.2.3", "v1.2.3", "1.0.0-rc.1"]) assert.equal(isExactSpec(s), true, s);
  for (const s of ["^1.2.3", "~1.2.3", ">=1", "1.x", "*", "github:o/r#1.2.3", "npm:a@1.2.3", "workspace:1.2.3", "file:../x"]) {
    assert.equal(isExactSpec(s), false, s);
  }
  for (const node of ["^24", "24.x", "24 - 26", ">=24 <25 || ~26.1", "<= 25"]) {
    assert.deepEqual(
      evaluate({ engines: { node } }, { exactPins: [] }).map((f) => f.code),
      ["upper-bound-engine-pin"],
      node,
    );
  }
}

function testWorkspaceBuildKeyParsing(): void {
  for (const k of [
    "x@https://codeload.github.com/o/r/tar.gz/68ad0ae5983a6feddb5c374034d24a121217b20d",
    "x@github:o/r#abc1234",
    "x@git+https://github.com/o/r.git#commit:abc1234def",
    "x@github:o/r#abc1234&path:packages/x",
    "x@github:o/r#path:p&abc1234",
  ]) {
    assert.equal(isCommitKeyedBuildKey(k), true, k);
  }
  for (const k of [
    "esbuild",
    "better-sqlite3@13.2.0",
    "@spencer-shadley/x@git+ssh://git@github.com/o/x.git",
    "x@github:o/r#master",
    "deadbeef",
    `addon-${"a".repeat(40)}`,
    `@scope/${"a".repeat(40)}-addon`,
    `@scope/${"a".repeat(40)}`,
    `x@${"a".repeat(40)}`,
    `x@github:o/r#${"a".repeat(40)}-stable`,
    "x@github:o/r#path:p",
  ]) {
    assert.equal(isCommitKeyedBuildKey(k), false, k);
  }
  assert.deepEqual(
    workspaceBuildKeys(
      'onlyBuiltDependencies: ["x@github:o/r#abc1234", esbuild, y@github:o/r#def5678]\nallowBuilds: {"z@github:o/r#abc1234":true, koffi: false}\n',
    ),
    ["z@github:o/r#abc1234", "koffi", "x@github:o/r#abc1234", "esbuild", "y@github:o/r#def5678"],
  );
  assert.deepEqual(
    workspaceBuildKeys(
      'onlyBuiltDependencies: [\n  "x@github:o/r#abc1234",\n  esbuild\n]\nallowBuilds:\n  x@github:o/r#abc1234: true\n',
    ),
    ["x@github:o/r#abc1234", "x@github:o/r#abc1234", "esbuild"],
  );
  assert.deepEqual(
    workspaceBuildKeys("onlyBuiltDependencies:\n  - x@github:o/r#abc1234 # approved\n"),
    ["x@github:o/r#abc1234"],
  );
  assert.deepEqual(workspaceBuildKeys("allowBuilds: [unclosed\n"), []);
  assert.deepEqual(
    workspaceBuildKeys(
      "packages:\n  - 'a/*'\nallowBuilds:\n  # note\n  esbuild: true\n  '@s/x@git+ssh://h/x.git': true\nonlyBuiltDependencies:\n  - koffi\n  - \"y@z#abc1234\"\nminimumReleaseAge: 1\n",
    ),
    ["esbuild", "@s/x@git+ssh://h/x.git", "koffi", "y@z#abc1234"],
  );
  assert.deepEqual(workspaceBuildKeys("onlyBuiltDependencies:\n- x@github:o/r#abc1234\nother:\n  - ignored\n"), ["x@github:o/r#abc1234"]);
  assert.deepEqual(workspaceBuildKeys("'allowBuilds':\n  esbuild: true\nother:\n  allowBuilds: {}\n"), ["esbuild"]);
  const parsed = parseWorkspaceBuilds('allowBuilds: {"@spencer-shadley/a": true, "@spencer-shadley/b": false}\n');
  assert.equal(parsed.allowBuilds["@spencer-shadley/a"], true);
  assert.equal(parsed.allowBuilds["@spencer-shadley/b"], false);
}

function testCliCanaryRootAndFleet(): void {
  const repoRoot = path.resolve(here, "..");
  assert.deepEqual(
    evaluateRoot(repoRoot).filter((f) => f.severity !== "warning" && f.code !== "exact-pin-no-reason"),
    [],
    "repo-template root package.json must have no internal/git/pm/npmrc blocking findings",
  );
  assert.equal(runStatus(fx("compliant")), 0);
  assert.equal(runStatus(fx("exact-no-reason")), 1);

  const root = mkdtempSync(path.join(tmpdir(), "no-pins-canary-"));
  try {
    const repo = path.join(root, "repos/infra/canary");
    mkdirSync(repo, { recursive: true });
    const manifest = path.join(repo, "package.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        engines: { node: ">=24.18.0 <25", pnpm: "11.17.0" },
        packageManager: "pnpm@9.15.0+sha512.abc",
        dependencies: { external: "1.2.3", "@spencer-shadley/pinned": "^1.0.0", git: "github:owner/repo#v1.2.3" },
      }),
    );
    const seeded = invokeCli(repo, "--json");
    assert.equal(seeded.status, 1);
    const parsed = parseReportJson(seeded.stdout);
    assert.deepEqual(
      parsed.findings.map((f) => f.code).toSorted((a, b) => a.localeCompare(b)),
      ["exact-pin-no-reason", "git-ref-pin", "internal-version-pin"],
    );
    const engineWarnings = [
      ["engines.node", "upper-bound-engine-pin"],
      ["engines.pnpm", "exact-engine-pin"],
    ];
    assert.deepEqual(
      parsed.warnings.map((f) => [f.field ?? "", f.code]),
      [...engineWarnings, ["packageManager", "exact-package-manager-declaration"]],
    );
    const fleet = invokeCli(root, "--all-repos", "--json");
    assert.equal(fleet.status, 1);
    const report = parseReportJson(fleet.stdout);
    assert.deepEqual(
      report.warnings.map((f) => [f.field ?? "", f.code, f.file ?? ""]),
      [...engineWarnings.map((w) => [...w, manifest]), ["dependencies", "exact-external-pin", manifest]],
    );
    assert.deepEqual(
      report.findings.map((f) => f.code).toSorted((a, b) => a.localeCompare(b)),
      ["exact-package-manager-pin", "git-ref-pin", "internal-version-pin"],
    );
    // Fatal errors must print before warnings on non-JSON stderr (code#18467).
    const stderrOrdered = invokeCli(root, "--all-repos");
    assert.equal(stderrOrdered.status, 1);
    const firstWarningIdx = stderrOrdered.stderr.indexOf("warning:");
    const lastFatalIdx = stderrOrdered.stderr.lastIndexOf("internal-version-pin:");
    assert.ok(lastFatalIdx >= 0 && firstWarningIdx > lastFatalIdx, "fatal errors must precede warnings");
    assertCanaryWarningsAndClean(root, repo, manifest);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function assertCanaryWarningsAndClean(root: string, repo: string, manifest: string): void {
  writeFileSync(manifest, JSON.stringify({ engines: { node: "24.18.0" } }));
  const warning = invokeCli(root, "--all-repos");
  assert.equal(warning.status, 0);
  assert.match(warning.stderr, /warning: exact-engine-pin: .*engines\.node/u);
  assert.match(warning.stdout, /warnings \(scannedRepos=1, scannedManifests=1\)/u);
  for (const node of [">=24.18.0", "<25 || >=26", "24 - *"]) {
    writeFileSync(
      manifest,
      JSON.stringify({
        engines: { node, pnpm: ">=9" },
        packageManager: "pnpm@latest",
        dependencies: { "@spencer-shadley/cli-wrappers": "github:spencer-shadley/cli-wrappers", external: "^1.0.0" },
      }),
    );
    assert.deepEqual(evaluateRoot(repo), []);
    const clean = invokeCli(root, "--all-repos");
    assert.equal(clean.status, 0);
    assert.equal(clean.stdout.trim(), "dependency-range-policy: ok (scannedRepos=1, scannedManifests=1)");
    assert.equal(clean.stderr, "");
  }
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@9.15.0" }));
  writeFileSync(manifest, JSON.stringify({ packageManager: "pnpm@9.15.0" }));
  const sameDecl = invokeCli(root, "--all-repos");
  assert.equal(sameDecl.status, 0, sameDecl.stderr);
  assert.match(sameDecl.stderr, /warning: exact-package-manager-declaration: .*pnpm@9\.15\.0/u);
  assertCanaryBuildSignalsAndDivergent(root, repo, manifest);
}

function assertCanaryBuildSignalsAndDivergent(root: string, repo: string, manifest: string): void {
  const sha = "4104142119d9f84c07f8d232c6c81d1aac1324df";
  writeFileSync(
    manifest,
    JSON.stringify({
      devEngines: { packageManager: { name: "pnpm", version: ">=11.17.0 <13" }, runtime: [{ name: "node", version: "24.18.0" }] },
      dependencies: { external: "1.2.3" },
      pnpm: { onlyBuiltDependencies: [`x@https://codeload.github.com/o/r/tar.gz/${sha}`, "esbuild"] },
    }),
  );
  writeFileSync(
    path.join(repo, "pnpm-workspace.yaml"),
    [
      "packages:",
      '  - "packages/*"',
      '"allowBuilds":',
      "  esbuild: true",
      `  "@repo-template/adoption-shell@https://codeload.github.com/o/r/tar.gz/${sha}": true`,
      "  '@spencer-shadley/x@git+ssh://git@github.com/o/x.git': true",
      "onlyBuiltDependencies:",
      "- esbuild",
      "- '@spencer-shadley/indentless'",
      "minimumReleaseAge: 10080",
      "",
    ].join("\n"),
  );
  const warned = invokeCli(root, "--all-repos", "--json");
  assert.equal(warned.status, 0, "warn-only signals never fail the canary");
  const warnedReport = parseReportJson(warned.stdout);
  assert.deepEqual(warnedReport.findings, []);
  const warnedPairs = warnedReport.warnings
    .map((f) => `${f.code}|${f.field ?? ""}`)
    .toSorted((a, b) => a.localeCompare(b));
  assert.deepEqual(warnedPairs, [
    "commit-keyed-allow-builds|pnpm-workspace.yaml",
    "commit-keyed-allow-builds|pnpm.onlyBuiltDependencies",
    "exact-engine-pin|devEngines.runtime(node).version",
    "exact-external-pin|dependencies",
    "internal-build-allowlist|allowBuilds",
    "internal-build-allowlist|allowBuilds",
    "upper-bound-engine-pin|devEngines.packageManager(pnpm).version",
  ]);
  rmSync(path.join(repo, "pnpm-workspace.yaml"));
  writeFileSync(manifest, JSON.stringify({ packageManager: "pnpm@11.17.0" }));
  const divergent = invokeCli(root, "--all-repos", "--json");
  assert.equal(divergent.status, 1);
  assert.ok(parseReportJson(divergent.stdout).findings.some((f) => f.code === "exact-package-manager-pin"));
  const empty = invokeCli(repo, "--all-repos");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /zero-repos-scanned/u);
  assert.match(empty.stdout, /failed \(scannedRepos=0, scannedManifests=0\)/u);
}

function seedRegistryFixture(root: string): string {
  const regRoot = path.join(root, "uncloned");
  mkdirSync(path.join(regRoot, "repos/infra/fleet-registry/docs/receipts"), { recursive: true });
  mkdirSync(path.join(regRoot, "repos/infra/fleet-registry/dist"), { recursive: true });
  writeFileSync(
    path.join(regRoot, "repos/infra/fleet-registry/docs/receipts/current-admitted-generation-v1.json"),
    JSON.stringify({ repoIds: ["pool-telemetry", "retired-repo"] }),
  );
  writeFileSync(
    path.join(regRoot, "repos/infra/fleet-registry/dist/fleet-registry-release.json"),
    JSON.stringify({
      repos: [
        { repoId: "pool-telemetry", lifecycle: "active" },
        { repoId: "retired-repo", lifecycle: "retired" },
      ],
    }),
  );
  writeFileSync(path.join(regRoot, "package.json"), JSON.stringify({ dependencies: { "pool-telemetry": "^1.2.3" } }));
  return regRoot;
}

function testSymlinksCyclesAndRetainedNodeModules(): void {
  const tmp = mkdtempSync(path.join(tmpdir(), "drp-15940-"));
  try {
    const dirType = process.platform === "win32" ? "junction" : "dir";
    const regRoot = seedRegistryFixture(tmp);
    assert.ok(fleetRepoNames(regRoot).has("pool-telemetry"));
    assert.deepEqual(evaluateRoot(regRoot).map((f) => f.code), ["internal-version-pin"]);

    const targetRepo = path.join(tmp, "external-target");
    const codeBacklink = path.join(tmp, "code-backlink");
    mkdirSync(path.join(targetRepo, ".claude/worktrees/agent-tmp"), { recursive: true });
    mkdirSync(path.join(targetRepo, "node_modules.empty-tree-retain/typescript"), { recursive: true });
    mkdirSync(path.join(targetRepo, "node_modules.staging/pkg"), { recursive: true });
    mkdirSync(codeBacklink, { recursive: true });
    writeFileSync(path.join(targetRepo, ".git"), "gitdir: /dev/null\n");
    writeFileSync(path.join(targetRepo, "package.json"), JSON.stringify({ dependencies: { "pool-telemetry": "^1.0.0" } }));
    writeFileSync(
      path.join(targetRepo, ".claude/worktrees/agent-tmp/package.json"),
      JSON.stringify({ dependencies: { bad: "github:o/r#abc1234" } }),
    );
    writeFileSync(
      path.join(targetRepo, "node_modules.empty-tree-retain/typescript/package.json"),
      JSON.stringify({ packageManager: "npm@8.19.4" }),
    );
    writeFileSync(
      path.join(targetRepo, "node_modules.staging/pkg/package.json"),
      JSON.stringify({ dependencies: { bad: "github:o/r#abc1234" } }),
    );
    writeFileSync(path.join(codeBacklink, "package.json"), JSON.stringify({ dependencies: { bad2: "github:o/r#abc1234" } }));
    symlinkSync(codeBacklink, path.join(targetRepo, ".code-owner"), dirType);
    symlinkSync(codeBacklink, path.join(targetRepo, ".fleet-observatory-owner"), dirType);

    const ws = path.join(tmp, "ws");
    mkdirSync(path.join(ws, "repos/infra"), { recursive: true });
    symlinkSync(path.join(regRoot, "repos/infra/fleet-registry"), path.join(ws, "repos/infra/fleet-registry"), dirType);
    symlinkSync(targetRepo, path.join(ws, "repos/infra/external-target"), dirType);
    symlinkSync(targetRepo, path.join(targetRepo, "cycle-back"), dirType);

    const report = scanFleetReport(ws);
    assert.equal(report.scannedRepos, 1);
    assert.equal(report.scannedManifests, 1, ".claude, .*-owner, and node_modules.* must be skipped");
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0]?.code, "internal-version-pin");

    const emptyWs = path.join(tmp, "empty-ws");
    mkdirSync(path.join(emptyWs, "repos/infra"), { recursive: true });
    const zeroReport = scanFleetReport(emptyWs);
    assert.equal(zeroReport.scannedRepos, 0);
    assert.equal(zeroReport.findings.some((f) => f.code === "zero-repos-scanned"), true);
    assert.equal(runStatus(emptyWs, ["--all-repos"]), 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function testMechanismScannerExtraction(): void {
  const sampleRegistry = [
    "export const NO_PINS_MECHANISM_PATTERNS: readonly string[] = [",
    "  // comment with ignored text",
    '  "synthetic-pin-(?![0-9a-f]{40}(?![0-9a-f]))[0-9a-f]{7,39}(?![0-9a-f])",',
    String.raw`  "syntheticCommit[\"']?\\s*[:=]\\s*[\"'][0-9a-f]{40}[\"']",`,
    "];",
  ].join("\n");
  const extracted = extractNoPinsMechanismPatterns(sampleRegistry);
  assert.equal(extracted.length, 2);

  const root = mkdtempSync(path.join(tmpdir(), "no-pins-mech-"));
  try {
    const write = (rel: string, body: string) => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), body);
    };
    write("package.json", "{}");
    for (const yaml of [
      "onlyBuiltDependencies:\n- ",
      "'allowBuilds':\n  ",
    ]) {
      const suffix = yaml.endsWith("- ") ? "" : ": true";
      write("pnpm-workspace.yaml", yaml + "'x@github:o/r#abc1234'" + suffix);
      assert.deepEqual(evaluateRoot(root).map((f) => f.code), ["commit-keyed-allow-builds"]);
      write("pnpm-workspace.yaml", yaml + "esbuild" + suffix);
      assert.deepEqual(evaluateRoot(root), []);
    }
    const sha40 = "a".repeat(40);
    write("tools/checks/repo/integrity/meta/retirement-registry-data.ts", sampleRegistry);
    write("docs/evict.md", `runtime/synthetic-pin-${sha40}/current.json\n`);
    write("docs/short.md", `runtime/synthetic-pin-${"c".repeat(7)}/current.json\n`);
    write("docs/chosen.md", `syntheticCommit: "${"ab".repeat(20)}"\n`);
    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: path.join(root, ".empty-gitconfig"),
    };
    const git = (args: string[]) =>
      spawnSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true, env: gitEnv });
    assert.equal(git(["init"]).status, 0);
    assert.equal(git(["add", "."]).status, 0);
    const found = scanNoPinsMechanisms(root)
      .map((finding) => finding.field?.split(":", 1)[0])
      .toSorted((a, b) => (a ?? "").localeCompare(b ?? ""));
    assert.deepEqual(found, ["docs/chosen.md", "docs/short.md"]);
    const registry = "tools/checks/repo/integrity/meta/retirement-registry-data.ts";
    const prefix = "export const NO_PINS_MECHANISM_PATTERNS = ";
    for (const bad of ["[]", "unknown", '["valid-token", unknown]', '["invalid["]', '["valid-token"']) {
      write(registry, prefix + bad);
      assert.deepEqual(scanNoPinsMechanisms(root).map((f) => f.code), ["no-pins-mechanism-unreadable"]);
    }
    const pattern = String.raw`\b(?:converge-serve-pin|ao-invoke-serve-pin)\b`;
    for (const literal of [JSON.stringify(pattern), `/${pattern}/iu`]) {
      write(registry, prefix + `[${literal}];`);
      for (const end of ["\n", "\r\n"]) {
        write("docs/group.md", ["converge-serve-pin", "ao-invoke-serve-pin", "xconverge-serve-pin", ""].join(end));
        assert.equal(git(["add", "docs/group.md"]).status, 0);
        assert.deepEqual(scanNoPinsMechanisms(root).map((f) => f.field), ["docs/group.md:1", "docs/group.md:2"]);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function testAdrBoundaryFixturesTwoWay(): void {
  assert.deepEqual(codes("internal-prepare-dist"), ["internal-prepare-dist", "internal-prepare-dist"]);
  assert.deepEqual(codes("internal-prepare-build-dist"), ["internal-prepare-dist"]);
  assert.deepEqual(codes("internal-build-allowlist"), [
    "internal-build-allowlist",
    "internal-build-allowlist",
    "internal-build-allowlist",
  ]);
  assert.deepEqual(codes("raw-ts-boundary"), [
    "raw-ts-at-node_modules-boundary",
    "raw-ts-at-node_modules-boundary",
  ]);
  for (const name of [
    "internal-prepare-dist",
    "internal-prepare-build-dist",
    "internal-build-allowlist",
    "raw-ts-boundary",
  ]) {
    const res = invokeCli(fx(name), "--json");
    assert.equal(res.status, 0, `${name} must exit 0 (warn-only)`);
    const parsed = parseReportJson(res.stdout);
    assert.deepEqual(parsed.findings, [], `${name} must have zero blocking findings`);
    assert.ok(parsed.warnings.length > 0, `${name} must emit warnings`);
    assert.ok(parsed.warnings.every((w) => w.severity === "warning"), `${name} warnings carry warning severity`);
  }

  for (const name of ["boundary-tagged", "boundary-compliant", "internal-prepare-non-emit-build"]) {
    assert.deepEqual(codes(name), [], `${name} must stay quiet`);
    assert.equal(runStatus(fx(name)), 0, `${name} must exit 0`);
  }

  assert.equal(prepareEmitsTsToJs({ scripts: { prepare: "tsc --noEmit" } }), false);
  assert.equal(prepareEmitsTsToJs({ scripts: { prepare: "tsc --noEmit && tsc -p tsconfig.build.json" } }), true);
  assert.equal(
    prepareEmitsTsToJs({
      scripts: { prepare: "pnpm run build", build: "node gen-contract.ts" },
      exports: { ".": "./src/index.ts" },
    }),
    false,
  );
  assert.equal(
    prepareEmitsTsToJs({
      scripts: { prepare: "pnpm run build", build: "node custom-build.ts" },
      main: "./dist/index.js",
    }),
    true,
  );
  const binFindings = boundaryFindings("/w", "/w", { name: "@spencer-shadley/x", bin: { cli: "./dist/cli.js" } }, new Set());
  assert.deepEqual(binFindings.map((f) => `${f.code}:${f.field ?? ""}`), ["internal-prepare-dist:bin"]);
  const badClass = boundaryFindings(
    "/w",
    "/w",
    { name: "@spencer-shadley/x", main: "./dist/index.js", boundaryClass: "not-an-adr-class" },
    new Set(),
  );
  assert.deepEqual(badClass.map((f) => f.code), ["internal-prepare-dist"]);
  const typesOnlyDist = boundaryFindings(
    "/w",
    "/w",
    { name: "@spencer-shadley/x", exports: { ".": { types: "./dist/index.d.ts", default: "./src/index.ts" } } },
    new Set(),
  );
  assert.deepEqual(typesOnlyDist, []);
}

function testNodeModulesRawTsFallback(): void {
  const tmp = mkdtempSync(path.join(tmpdir(), "drp-raw-ts-nm-"));
  try {
    mkdirSync(path.join(tmp, "node_modules/ext-ts"), { recursive: true });
    writeFileSync(path.join(tmp, "node_modules/ext-ts/package.json"), JSON.stringify({ name: "ext-ts", main: "./index.ts" }));
    writeFileSync(path.join(tmp, "package.json"), JSON.stringify({ dependencies: { "ext-ts": "github:someone/ext-ts" } }));
    assert.deepEqual(evaluateRoot(tmp).map((f) => f.code), ["raw-ts-at-node_modules-boundary"]);
    assert.equal(runStatus(tmp), 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function testParseIssueListEnvelope(): void {
  const envelopeWithTelemetry = [
    JSON.stringify({ ok: true, workflow: "gh.issue-list", data: [{ number: 7, title: "ts-direct:internal-prepare-dist:demo: x", state: "OPEN" }] }),
    JSON.stringify({ schema: "CliWrappersWatchdogCoverageV1", matched: true }),
  ].join("\n");
  assert.equal(parseIssueListRows(envelopeWithTelemetry).length, 1);
  assert.deepEqual(parseIssueListRows(JSON.stringify({ ok: true, data: [] })), []);
  assert.deepEqual(parseIssueListRows("[]"), []);
  assert.throws(() => parseIssueListRows(JSON.stringify({ ok: false, error: "rate_limited" })), /rate_limited/u);
  assert.throws(() => parseIssueListRows("nope"), /no issue rows/u);
  assert.throws(() => parseIssueListRows(""), /empty/u);

  const winInv = resolveFleetCliInvocation({}, "win32");
  assert.equal(winInv.command, "cmd.exe");
  assert.deepEqual(winInv.prefixArgs, ["/d", "/c", "fleet-cli"]);
  const linuxInv = resolveFleetCliInvocation({}, "linux");
  assert.equal(linuxInv.command, "fleet-cli");
  const customInv = resolveFleetCliInvocation({ FLEET_CLI: "node /tmp/custom-cli.mjs" }, "win32");
  assert.equal(customInv.command, "node");
  assert.deepEqual(customInv.prefixArgs, ["/tmp/custom-cli.mjs"]);
}

const DEFAULT_CREATE_OK: FleetCliResult = { status: 0, stdout: '{"ok":true}', stderr: "" };

function makeRecordingRunner(
  recorded: Array<{ args: readonly string[]; timeoutMs: number | undefined }>,
  listResult: FleetCliResult,
  createResult: FleetCliResult = DEFAULT_CREATE_OK,
): FleetCliRunner {
  return (args, _env, timeoutMs) => {
    recorded.push({ args: [...args], timeoutMs });
    return args[1] === "issue-list" ? listResult : createResult;
  };
}

function testAutoFilingDedupeAndCatchall(): void {
  const demoRows = ["a", "b"].map((n) => ({
    code: "internal-prepare-dist",
    severity: "warning" as const,
    detail: n,
    file: path.join("/w", "repos/infra/demo/packages", n, "package.json"),
  }));
  const recorded: Array<{ args: readonly string[]; timeoutMs: number | undefined }> = [];
  const emptyEnvelope = `${JSON.stringify({ ok: true, data: [] })}\n${JSON.stringify({ schema: "CliWrappersWatchdogCoverageV1" })}\n`;
  assert.deepEqual(
    fileBoundaryIssues("/w", demoRows, makeRecordingRunner(recorded, { status: 0, stdout: emptyEnvelope, stderr: "" }), { startOffset: 0 }),
    ["filed ts-direct:internal-prepare-dist:demo"],
  );
  assert.deepEqual(recorded.map((c) => c.args[1]), ["issue-list", "issue-create"]);
  const [firstCall, secondCall] = recorded;
  assert.ok(firstCall && secondCall);
  assert.equal(secondCall.args.includes("--allow-catchall-repo"), false);
  const firstTimeout = firstCall.timeoutMs ?? 0;
  const secondTimeout = secondCall.timeoutMs ?? 0;
  assert.ok(firstTimeout > 0 && firstTimeout <= 15_000);
  assert.ok(secondTimeout > 0 && secondTimeout <= 15_000);

  recorded.length = 0;
  const openEnvelope = JSON.stringify({
    ok: true,
    data: [{ number: 12, title: "ts-direct:internal-prepare-dist:demo: ADR ts-direct boundary finding", state: "OPEN" }],
  });
  assert.deepEqual(
    fileBoundaryIssues("/w", demoRows, makeRecordingRunner(recorded, { status: 0, stdout: openEnvelope, stderr: "" })),
    [],
  );
  assert.deepEqual(recorded.map((c) => c.args[1]), ["issue-list"]);

  recorded.length = 0;
  const closedEnvelope = JSON.stringify({
    ok: true,
    data: [{ number: 12, title: "ts-direct:internal-prepare-dist:demo: ADR ts-direct boundary finding", state: "CLOSED" }],
  });
  assert.deepEqual(
    fileBoundaryIssues("/w", demoRows, makeRecordingRunner(recorded, { status: 0, stdout: closedEnvelope, stderr: "" })),
    ["filed ts-direct:internal-prepare-dist:demo"],
  );
  assert.deepEqual(recorded.map((c) => c.args[1]), ["issue-list", "issue-create"]);

  for (const [repo, file, expectCatchall] of [
    ["code", path.join("/w", "package.json"), true],
    ["agent-orchestrator", path.join("/w", "repos/infra/agent-orchestrator/package.json"), true],
    ["gmail-markdown", path.join("/w", "repos/fetchbranch/products/gmail-markdown/package.json"), false],
    ["fetchbranch-identity", path.join("/w", "repos/fetchbranch/shared/fetchbranch-identity/packages/core/package.json"), false],
  ] as const) {
    recorded.length = 0;
    const rows = [{ code: "internal-build-allowlist", severity: "warning" as const, detail: "d", file }];
    assert.deepEqual(
      fileBoundaryIssues("/w", rows, makeRecordingRunner(recorded, { status: 0, stdout: '{"ok":true,"data":[]}', stderr: "" })),
      [`filed ts-direct:internal-build-allowlist:${repo}`],
    );
    const createCall = recorded.find((c) => c.args[1] === "issue-create");
    assert.ok(createCall, `expected issue-create for ${repo}`);
    assert.equal(createCall.args.includes("--allow-catchall-repo"), expectCatchall, `${repo} catchall flag`);
    assert.equal(createCall.args.includes("--justification"), expectCatchall, `${repo} justification flag`);
  }
}

function testAutoFilingErrorsAndBudget(): void {
  const demoRows = [
    { code: "internal-prepare-dist", severity: "warning" as const, detail: "a", file: path.join("/w", "repos/infra/demo/package.json") },
  ];
  const recorded: Array<{ args: readonly string[]; timeoutMs: number | undefined }> = [];
  for (const bad of [
    { status: 0, stdout: "nope", stderr: "" },
    { status: 0, stdout: '{"ok":false,"error":"blocked"}', stderr: "" },
    { status: 1, stdout: "", stderr: "gateway down" },
    { status: null, stdout: "", stderr: "", error: "ETIMEDOUT" },
  ] satisfies FleetCliResult[]) {
    assert.match(fileBoundaryIssues("/w", demoRows, makeRecordingRunner(recorded, bad))[0] ?? "", /^could not file/u);
  }

  let fakeNow = 1000;
  const timeouts: number[] = [];
  const slowRunner: FleetCliRunner = (args, _env, timeoutMs) => {
    timeouts.push(timeoutMs ?? -1);
    fakeNow += 9_000;
    return args[1] === "issue-list"
      ? { status: 0, stdout: '{"ok":true,"data":[]}', stderr: "" }
      : DEFAULT_CREATE_OK;
  };
  const twoGroups = [
    { code: "internal-prepare-dist", severity: "warning" as const, detail: "a", file: path.join("/w", "repos/infra/one/package.json") },
    { code: "internal-prepare-dist", severity: "warning" as const, detail: "b", file: path.join("/w", "repos/infra/two/package.json") },
  ];
  const budgetLog = fileBoundaryIssues("/w", twoGroups, slowRunner, {
    now: () => fakeNow,
    budgetMs: 15_000,
    startOffset: 0,
  });
  assert.equal(budgetLog.length, 1, "second group must stop when 15s budget is exceeded");
  assert.deepEqual(timeouts, [15_000, 6_000], "each call receives remaining budget as timeout");
}

testCorePolicyPredicates();
testWorkspaceBuildKeyParsing();
testCliCanaryRootAndFleet();
testSymlinksCyclesAndRetainedNodeModules();
testMechanismScannerExtraction();
testAdrBoundaryFixturesTwoWay();
testNodeModulesRawTsFallback();
testParseIssueListEnvelope();
testAutoFilingDedupeAndCatchall();
testAutoFilingErrorsAndBudget();
process.stdout.write("dependency-range-policy selfcheck: ok\n");
