// @hermetic-boundary reason="Git and the CLI share the isolated env from buildHermeticTestEnvironment for the fixture checkout."
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { buildHermeticTestEnvironment } from "../hermetic-test-preload/env.ts";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  FORBIDDEN_GROK_CONSTITUTION_REMINDER,
  LATE_SECOND_NAME_NON_DOC_THRESHOLD,
  analyzeSkillMdContent,
  checkSkillMdIntegrity,
  isNonDocCodeLine as isNonDocumentCodeLine,
} from "./index.ts";

await test("skill integrity conformance fixtures", () => {
  const valid = [
    "---",
    "name: valid-skill",
    "description: A well-formed skill",
    "---",
    "",
    "# Valid",
    "",
    "Procedure text only.",
    "",
  ].join("\n");

  assert.deepEqual(analyzeSkillMdContent(valid, "skills/valid/SKILL.md"), []);

  const missingFrontmatter = analyzeSkillMdContent("# Missing frontmatter\n", "skills/bad/SKILL.md");
  assert.ok(missingFrontmatter.some((v) => v.code === "missing_yaml_frontmatter_prefix"));

  const shebangPrefix = analyzeSkillMdContent(
    ["#!/usr/bin/env node", "import fs from 'node:fs';", "---", "name: corrupted", "---", ""].join(
      "\n",
    ),
    "skills/shebang/SKILL.md",
  );
  assert.ok(shebangPrefix.some((v) => v.code === "missing_yaml_frontmatter_prefix"));
  assert.ok(shebangPrefix.some((v) => v.code === "script_body_prefix"));

  const importPrefix = analyzeSkillMdContent(
    ["import { x } from './x.ts';", "export const y = 1;", ""].join("\n"),
    "skills/import/SKILL.md",
  );
  assert.ok(importPrefix.some((v) => v.code === "missing_yaml_frontmatter_prefix"));
  assert.ok(importPrefix.some((v) => v.code === "script_body_prefix"));

  assert.equal(isNonDocumentCodeLine("import fs from 'node:fs';"), true);
  assert.equal(isNonDocumentCodeLine("# Heading"), false);
  assert.equal(isNonDocumentCodeLine("- bullet"), false);

  const codeChunk = Array.from({ length: LATE_SECOND_NAME_NON_DOC_THRESHOLD + 5 }, (_, index) =>
    `const x${String(index)} = ${String(index)};`,
  ).join("\n");
  const lateSecond = [
    "---",
    "name: first-skill",
    "description: starts valid",
    "---",
    "",
    codeChunk,
    "",
    "---",
    "name: second-skill",
    "description: late concat",
    "---",
    "",
  ].join("\n");
  const late = analyzeSkillMdContent(lateSecond, "skills/late/SKILL.md");
  assert.ok(
    late.some((v) => v.code === "late_second_name_frontmatter"),
    `expected late_second_name_frontmatter, got ${JSON.stringify(late)}`,
  );

  const hostInjection = analyzeSkillMdContent(
    [
      "---",
      "name: grok-injected",
      "description: forgot",
      "---",
      "",
      FORBIDDEN_GROK_CONSTITUTION_REMINDER,
      "",
      "# Title",
      "",
    ].join("\n"),
    "skills/grok-injected/SKILL.md",
  );
  assert.ok(
    hostInjection.some((v) => v.code === "host_specific_skill_injection"),
    `expected host_specific_skill_injection, got ${JSON.stringify(hostInjection)}`,
  );

  const noReminder = analyzeSkillMdContent(
    ["---", "name: no-reminder", "description: ok", "---", "", "# Title", ""].join("\n"),
    "skills/no-reminder/SKILL.md",
  );
  assert.deepEqual(noReminder, [], "model-agnostic skills must not require a Grok constitution line");

  const fencedExample = [
    "---",
    "name: doc-skill",
    "description: has markdown examples",
    "---",
    "",
    "Example skill definition:",
    "",
    "```markdown",
    "---",
    "name: nested-example",
    "description: should not be parsed as a real skill header",
    "---",
    "```",
    "",
    codeChunk,
  ].join("\n");
  assert.deepEqual(
    analyzeSkillMdContent(fencedExample, "skills/docs/SKILL.md"),
    [],
    "fenced example frontmatter must not trip late-second detection",
  );

  const belowThresholdCode = Array.from(
    { length: Math.max(1, LATE_SECOND_NAME_NON_DOC_THRESHOLD - 5) },
    (_, index) => `const y${String(index)} = ${String(index)};`,
  ).join("\n");
  const belowThreshold = [
    "---",
    "name: first-skill",
    "description: short code block then second name is still under threshold",
    "---",
    "",
    belowThresholdCode,
    "",
    "---",
    "name: second-skill",
    "description: under threshold",
    "---",
    "",
  ].join("\n");
  assert.deepEqual(
    analyzeSkillMdContent(belowThreshold, "skills/under/SKILL.md"),
    [],
    "second name under non-doc threshold must pass",
  );

  const fixtureBodies: Record<string, string> = {
    "skills/ok/SKILL.md": valid,
    "skills/bad/SKILL.md": "#!/usr/bin/env node\n",
  };
  const listed = `${Object.keys(fixtureBodies).join("\0")}\0`;
  const repoResult = checkSkillMdIntegrity({
    repoRoot: String.raw`C:\fixture-root`,
    gitLsFiles: () => listed,
    readText: (absolutePath) => {
      const normalized = absolutePath.replaceAll("\\", "/");
      const relative = Object.keys(fixtureBodies).find((key) => normalized.endsWith(key));
      assert.ok(relative, `unexpected read: ${absolutePath}`);
      return relative ? (fixtureBodies[relative] ?? "") : "";
    },
});
assert.equal(repoResult.status, "fail");
assert.equal(repoResult.checkedCount, 2);
assert.ok(repoResult.violations.some((v) => v.path === "skills/bad/SKILL.md"));
});

await test("CLI reads tracked working files from the selected checkout", (context) => {
  const { root, env } = buildHermeticTestEnvironment({ prefix: "skill-check-" });
  context.after(() => { rmSync(root, { recursive: true, force: true }); });
  const cli = fileURLToPath(new URL("../check-skill-md-integrity.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath, [cli, "--root", root], { env, encoding: "utf8" });
  assert.equal(run().status, 1);
  assert.equal(spawnSync("git", ["init", root], { env }).status, 0);
  for (const base of ["skills", ".claude/skills", ".agents/skills"]) {
    const folder = join(root, base, "example");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "---\nname: ok\n---");
  }
  assert.equal(spawnSync("git", ["add", "-f", "."], { cwd: root, env }).status, 0);
  writeFileSync(join(root, "skills", "SKILL.md"), "untracked");
  const check = () => checkSkillMdIntegrity({
    repoRoot: root,
    gitLsFiles: (args, cwd) => spawnSync("git", ["ls-files", ...args], { cwd, env, encoding: "utf8" }).stdout,
  });
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.deepEqual(JSON.parse(clean.stdout), check());
  assert.equal(check().checkedCount, 3);
  const tracked = join(root, "skills/example/SKILL.md");
  writeFileSync(tracked, "import bad");
  const dirty = run();
  assert.equal(dirty.status, 1);
  assert.deepEqual(JSON.parse(dirty.stderr), check());
  rmSync(tracked);
  assert.match(run().stderr, /ENOENT/);
});
