# {{PROJECT_NAME}}

<!-- TODO(setup): one-paragraph description — what this is, who it serves, the ONE core feature. -->

Bootstrapped from [repo-template](https://github.com/spencer-shadley/repo-template) — the living
standard for this workspace's repos. Structure below is load-bearing: agents (triage, review,
audit, the autonomous loop) rely on these paths.

| Path | Purpose |
|---|---|
| `AGENTS.md` | THE operating manual for agents: commands, verify gate, risk tiers |
| `docs/adr/` | Architecture Decision Records — decide-once, audit-forever |
| `docs/QUALITY-LINT.md` | required repo-quality bootstrap, including install/check of the versioned default-branch commit guard |
| `pnpm dup` | manual advisory duplicate-code scan with its report on stdout |
| `docs/PACKAGE-MANAGER.md` | central latest-tracking selection, Corepack enrollment and versionless consumer acceptance |
| packages/repo-quality/hermetic-test-preload/ | private test roots, shared sync/async writer fences and declared genuine cache-byte restore; see the hermetic lifetime contract in docs/QUALITY-LINT.md |
| `packages/repo-quality/default-branch-guard/` | portable guard implementation used by the package export; adoption installs it into Git hooks |
| `packages/repo-quality/check-skill-md-integrity/` | Run `fleet-check-skill-md-integrity --root <checkout>` to validate tracked skills. |
| `packages/repo-quality/affected-tests/` | shared affected-test selector and the `fleet-test-affected` bin; `pnpm test` runs only the tests a diff affects, `pnpm test:all` the whole suite (see docs/QUALITY-LINT.md) |
| `packages/repo-quality/changed-lint/` | the `fleet-lint-changed` bin: ESLint on changed files, failing only on lines the change added |
| `docs/QUEUE-ENROLLMENT.md` | how this repo joins the autonomous flywheel — enrollment is the default, opt-out needs an ADR |
| `docs/INCIDENTS.md` | curated post-mortems (majors only) |
| `docs/RUNBOOK.md` | recovery recipes specific to this repo |
| `docs/OBSERVABILITY.md` | what we log/measure and where to look |
| `.ops/README.md` | incident stream schema and append rules |
| `.ops/incidents.jsonl` | machine incident stream (appears lazily; append-only; weekly-rotated) |
| `contracts/local-ci/v2/` | versioned machine-readable LocalCiContractV2 schema and fixtures |
| `local-ci.json` | repository-owned validation profile; resolve destination commands and identity during adoption (see `docs/QUEUE-ENROLLMENT.md`) |
| `contracts/local-ci/v3/` | LocalCiContractV3 (required `detectionProof` per command) and LocalCiOutcomeV1 (`pass\|fail\|skipped\|could-not-execute`) schemas and fixtures |
| `contracts/product-overlay/v1/` | versioned machine-readable ProductPlatformOverlayV1 and registry overlay schemas |
| `contracts/test-harness/v1/` | versioned machine-readable TestHarnessProfileV1 schema and fixtures for portable Vitest generation |
| `product-overlay.yaml` | portable product/platform overlay declaring supported platforms, roles, and dormant revisit triggers |
| `technology-registry.overlay.yaml` | portable technology registry overlay declaring lifecycle states and rationales |
| `component-registry.overlay.yaml` | portable component registry overlay declaring lifecycle states and rationales |
| `scripts/proof-of-detection/` | meta-gate that plants each command's detection-proof fixture and asserts non-zero exit; reference `theme-dual-mode-lint` detector proves it |
| `.runtime-artifact-registry.json` | machine-readable registry of file-precise runtime artifacts, cross-checked against tagged `.gitignore` lines |
| `model-boundary.json` | machine-readable model boundary: gateway, provider-specific exceptions, owner |
| `.user-surface-lint.json` | configured user-facing source globs and justified allowlist for developer-leak lint |
| `.user-surface-lint.schema.json` | schema for the user-surface leak lint config |
| `@spencer-shadley/repo-quality/lint-user-surface-leaks` | deterministic lint preventing developer/operator internals in user-visible literals |
| `scripts/provision-canonical-labels.ts` | portable label provisioning with verified current-producer evidence; ships with `governed-intake-release.ts` and both `scripts/generated/fleet-law` dependencies |
| `docs/FLEET-LABEL-VOCABULARY.md` | Code-owned projection consumption, inherited issue forms, and history-preserving label adoption |
| `packages/repo-quality/secret-scan.ts` | shared Betterleaks current-tree, staged, and onboarding-history scan recipes |
| `plans/archive/` | archived completed plan specs/results/logs |
| `TODO.md` | one-shot setup survey (deleted once setup completes) |
| `docs/ARCHITECTURE.md` | the system map agents load when entering cold |
| `GEMINI.md` | thin pointer to AGENTS.md for Gemini |
| `.gitignore` | secret/transient ignore baseline, including incident-log tracking exceptions |
| `.github/workflows/ci.yml` | advisory clean-room CI skeleton |
| `.github/pull_request_template.md` | review prompts for side effects and obligations |
| account `.github/ISSUE_TEMPLATE/` | inherited account-wide issue intake from `spencer-shadley/.github`; local overrides are forbidden |
| account `SECURITY.md` | inherited account-wide security policy from `spencer-shadley/.github`, pointing at the root [code SECURITY.md](https://github.com/spencer-shadley/code/blob/master/SECURITY.md); add a repo `SECURITY.md` only for repo-specific rules |

**Start here**
1. `AGENTS.md`
2. `docs/ARCHITECTURE.md`
4. `docs/adr/0001-design-philosophies.md`
5. `.ops/README.md`
6. `model-boundary.json`

Setup markers have two tiers: normal markers can be answered during adoption; must-answer markers
block the first plan because they define safety boundaries. Audit command:
`grep -rnE 'TODO\(setup!?\):|\{\{[A-Z0-9_]+\}\}' --exclude-dir=.git .` — zero hits = fully
configured.

Workspace context: use the template [migration playbook](https://github.com/spencer-shadley/repo-template/blob/master/docs/MIGRATION.md) when applying this
living template to an existing repo.

Issue forms are **not** portable template payload. Normal repositories inherit the live account-wide
forms from [`spencer-shadley/.github`](https://github.com/spencer-shadley/.github/tree/main/.github/ISSUE_TEMPLATE).
A local `.github/ISSUE_TEMPLATE/**` file or local issue-template `config.yml` suppresses that
inheritance and is therefore forbidden by default. Repo Template does not carry, overlay, or
materialize a local issue form.


Generic create-only consumers use the content-addressed inert contract at
`release/inert-seed-manifest.json` and `release/release-payload-set.json` (generated by `pnpm release:payload` into the tagged release tree, never committed to the default branch), not every portable row in
the raw overlay map. This preserves the pre-custody ban on local issue-template and workflow
authority, leaves raw Template-self documents for an explicit portable projection, and keeps the
complete post-custody Template structure available to overlay tools.

Model-backed flows are declared by capability, not by vendor. If this repo serves or configures model
tasks, update `model-boundary.json` during adoption with the gateway or adapter registry it owns,
the provider-specific adapter/catalog/config paths it legitimately contains, and the owning role for
those exceptions. Do not choose a sacred default model in template setup; roles select capabilities,
and serving provenance remains mandatory.

**User-surface leak lint**

Repos with user-facing screens or response messages must set `.user-surface-lint.json` `include`
globs to the files that contain those strings, then run
`node ./node_modules/@spencer-shadley/repo-quality/lint-user-surface-leaks.mjs --config .user-surface-lint.json` in the verify gate. Use
`allowlist` entries only with `path`, optional `line`/`rule`/`match`, and a human-readable
`justification`; repos with no user surface keep `include: []`, which no-ops with an explicit notice.


## Quality lint (required)

See [docs/QUALITY-LINT.md](./docs/QUALITY-LINT.md). Bootstrap without `@spencer-shadley/repo-quality` + wired lint
and Betterleaks verify is incomplete.
