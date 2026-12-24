# Quality lint (required bootstrap)

**Bootstrap is incomplete without the fleet quality lint gate.** Small files and bounded complexity
are not optional style preference — they are the parallel-land and agent-maintainability bar.

## Required artifacts (every new / adopted repo)

| Path | Role |
|------|------|
| `@spencer-shadley/repo-quality` | Git-consumed kit: `qualityRules()`, Knip, Betterleaks, and advisory jscpd wrappers/config — max-lines 500, complexity, sonarjs, Unicorn's unopinionated safety baseline, exhaustive core rules |
| `eslint.config.ts` (or `.mjs` / `.js`) | Flat config that **imports and spreads** `qualityRules()` from the kit |
| `package.json` scripts | `"lint": "eslint ."` (or equivalent) and **`verify` must run lint** |
| `eslint-suppressions.json` | Required central baseline for grandfathered lint debt; generated with `eslint . --suppress-all` |

## Land-gate selector (required for TypeScript/JavaScript consumers)

`@spencer-shadley/repo-quality/quality-lint-simple-diff.json` is the canonical
`simpleDiff.quality-lint` declaration. The template projects it into `local-ci.json`; every
TypeScript/JavaScript consumer must retain that class or declare a covering superset. It allows the
following kit-consume / lint-adapter paths only:

```text
eslint.config.*
eslint.quality.*
eslint-suppressions.json
package.json
pnpm-lock.yaml
package-lock.json
docs/QUALITY-LINT.md
scripts/verify-quality-lint*
```

When exactly one declared class covers every changed path, the land gate runs blocking `pnpm lint`.
Unknown, mixed, malformed, or ambiguous diffs retain the repository's full declared gate. Do not
skip-gate a quality-lint consume, and do not copy ESLint, Knip, jscpd, or Betterleaks policy into
the class: the kit remains the policy source of truth.

## Default-branch commit guard (required at adoption and enrollment)

A canonical checkout is a reference, not a workspace (DOCTRINE §36). The kit ships a versioned Git
hook that refuses a commit on the default branch of a canonical checkout and prints the exit: commit
from a linked worktree (`git worktree add -b <topic> ../<repo>-<topic> origin/<default>`, or
`fleet-cli git session-worktree` on fleet hosts). Linked worktrees, other branches and detached
HEAD are unaffected. It is a hook only, never an ACL, read-only attribute or OS lock (code#4094).

Run once when a repository is adopted or a checkout is enrolled (hooks are not tracked by Git, so
every fresh clone needs it):

```bash
node ./node_modules/@spencer-shadley/repo-quality/default-branch-guard.mjs install
node ./node_modules/@spencer-shadley/repo-quality/default-branch-guard.mjs check   # exit 1 on drift
```

`install` writes `pre-commit`, `pre-merge-commit`, and `prepare-commit-msg` into the path from
`git rev-parse --git-path hooks` (so `core.hooksPath` is honored). `prepare-commit-msg` closes the
cherry-pick/revert gap left by the other two hooks. An older guard is upgraded only when the entire
hook exactly matches a previously generated guard body; a composed hook containing the guard marker
is treated as foreign and is never overwritten. `check` reports each hook as `current`, `outdated`,
`missing` or `foreign`. Pin `@spencer-shadley/repo-quality` at or after 1.12.0.

## Affected tests (`pnpm test` runs what a diff affects; repo-template#549)

Spencer, 6:12:41 PM PT, Nov 9 2026: "it's critical we make it near-blocked to blanket run things
like npm test instead of the affected version". The kit's `fleet-test-affected` bin makes the
affected run the default: point `scripts.test` at it with the repository's full-suite test globs
as the universe, and keep the whole suite under `test:all` for the gate.

```json
"test": "fleet-test-affected \"tests/**/*.test.ts\" \"src/**/*.test.ts\"",
"test:affected": "pnpm test",
"test:all": "node --test \"tests/**/*.test.ts\" \"src/**/*.test.ts\"",
"test:edit": "fleet-test-affected --files"
```

- Changed paths: `git diff` from the merge base of `origin/HEAD` (fallback `origin/master`,
  `origin/main`, `master`, `main`; `--base <ref>` overrides) plus staged, unstaged and untracked files.
- Selection: the shared selector (`@spencer-shadley/repo-quality/affected-tests/select`, moved from
  Code): changed tests, tests that import a changed file through any chain of relative imports,
  tests that name it, fixtures, changed `package.json` scripts and directory references. Only files
  the globs match can run; each runs as its own `node --test <file>`, a quarter of the threads at once (at least 4, never more than the threads).
- Nothing affected prints `fleet-test-affected: no affected tests for <n> changed path(s)` and exits 0.
- `--list` prints the selection and why; `--all` runs every file the globs match; `--files <file>...`
  runs exactly those files (`pnpm test:edit <file>`).
- `--node-arg <flag>` (repeatable) reaches every child, for example
  `--node-arg --import=@spencer-shadley/repo-quality/hermetic-test-preload.mjs`.
- `--run-map <src>=<out>` runs compiled output: with `--run-map tests/=dist/tests/` and the
  universe `"dist/tests/**/*.test.js"`, a change selecting `tests/a.test.ts` runs `dist/tests/a.test.js`.
- Selection only picks `*.test.*` and `*.selfcheck.*` files; `--all` runs everything the globs match.

- `--gate` is for a land-gate command that runs the affected tests directly. It adds one stage line per file and
  the failed files, so the gate can tell a test that already fails at the base commit from one the change broke.

The merge gate (`verify`) must call `test:all`, never `test`, so it still runs the full suite.

## Lint only what a change added

`node ./node_modules/@spencer-shadley/repo-quality/changed-lint.mjs [--base <ref>] <changed path>...`
(bin `fleet-lint-changed`) runs the repository's ESLint on the changed files and fails only for errors on
lines the change added. Exit 2 or 124 means it could not read the diff or ran out of time, not that lint failed.
Use it as a `local-ci.json` command with `{{changedPaths}}`.

## Knip (required for TypeScript/JavaScript repos)

The kit owns `knip.json`, whose policy sets `rules.cycles` to `"error"`. Consumers must invoke the
published kit wrapper, not copy that file:

```json
"knip": "node ./node_modules/@spencer-shadley/repo-quality/knip.mjs"
```

The wrapper always runs both `knip` and `knip --strict`, failing on either result. Strict mode's
production analysis is complementary to the default run; it does not replace it. Put `pnpm knip`
in both `verify` and `verify:self` where that script exists. A local `knip.json` may carry a
repo-specific exception only with its tracked GitHub issue URL; it must not duplicate or become the
source of truth for the kit's cycle policy. Put any wrapper-merged, repo-specific ignores in
`knip.overrides.json` and record their issue URL in its `issue` field; the wrapper always restores
`cycles: "error"` after merging it.

Do not add `dependency-cruiser` fleet-wide. Use it only in a specific repository when its
transitive architectural rules cannot be expressed by Knip and `eslint-plugin-boundaries`.

## Secret scan (required, fail-closed)

The kit owns the Betterleaks recipe. Betterleaks must be installed on the host `PATH` (Code#1853
owns that host installation); a missing binary fails the gate with an install pointer and is never
treated as a skip. Do not add Gitleaks as a fleet recipe, and do not add Semgrep fleet-wide.

```json
"secret:dir": "node ./node_modules/@spencer-shadley/repo-quality/secret-scan.mjs dir",
"secret:staged": "node ./node_modules/@spencer-shadley/repo-quality/secret-scan.mjs staged",
"secret:history": "node ./node_modules/@spencer-shadley/repo-quality/secret-scan.mjs history"
```

`pnpm verify` must run `pnpm secret:dir`, which executes `betterleaks dir . --redact` and fails
on findings except a documented Betterleaks baseline. The land path runs `pnpm secret:staged`,
which executes `betterleaks git . --pre-commit --staged --redact`. During onboarding, run
`pnpm secret:history` once to scan the full history (`betterleaks git . --redact`).

Betterleaks defaults plus this wrapper are the policy source of truth. Do not copy a
`.betterleaks.toml` into every consumer. A repo-local `.betterleaks.toml` is allowed only for
additional, issue-linked allowlist/baseline entries; it must contain the tracked GitHub issue URL
that owns each exception.

## Duplicate-code scan (required, advisory v1)

The kit owns the jscpd v5 policy and wrapper. Consumers must run it through the kit rather than
vendoring the policy:

```json
"dup": "node ./node_modules/@spencer-shadley/repo-quality/jscpd.mjs"
```

Run `pnpm dup` in both `verify` and `verify:self` where that script exists. The scanner prints its
AI report to stdout and writes `.ops/jscpd-ai.txt`. Clone findings are advisory in v1 and never
fail verification; only a scanner execution failure is non-zero. A local `.jscpd.json` is not the
policy source of truth: it may not lower `minLines` below 10 or `minTokens` below 100, and it may
not add a fail threshold without a tracked GitHub issue URL. Promotion to fail-closed requires a
separate issue with measured clone volume.

## Required dependency (dev)

```json
"@spencer-shadley/repo-quality": "github:spencer-shadley/repo-template#05b0100ae2673337a2bce0c5b2358df5280337f4&path:packages/repo-quality"
```

Pin a commit at or after `05b0100` (repo-quality 1.11.0), the first to carry
`./hermetic-test-preload/lint`, which the seeded `eslint.config.ts` imports for its default
`hermeticTestRules()` block. Package release tags are not required; consumers pin commits.

The kit owns ESLint, `@eslint/js`, `globals`, `typescript-eslint`, sonarjs, and unicorn. JS-only
repos may call `qualityRules({ typescript: false })`.

The template root uses `file:packages/repo-quality` for its private workspace dev dependency.
That keeps pnpm's workspace link intact while allowing npm to prepare a Git-subpath consumer;
consumer repositories continue using the GitHub path above. The merge-blocking
`pnpm repo-quality:npm:check` creates a clean temporary npm consumer, installs that Git-subpath,
and runs the lock-backed `npm ci` consumer gate against the installed dependency manifest. Set
`REPO_QUALITY_NPM_SPEC` when checking a specific producer spec.

### Adopt hermetic tests in an existing repository (#431)

The consumer repository owns this migration and its review. Updating Repo Template does not
change an existing consumer's package scripts, ESLint configuration, or tests. Pin and install
the published kit as described above; keep the consumer's existing test runner and arguments.

1. Add the published preload to every ordinary Node test entry point, including subprocess
   entry points that start a new Node test process. For example:

   ```json
   "test": "node --import @spencer-shadley/repo-quality/hermetic-test-preload.mjs --test tests/*.test.mjs"
   ```

   The `.mjs` launcher applies isolation before tests load. The extensionless
   `@spencer-shadley/repo-quality/hermetic-test-preload` export contains helper functions;
   importing that library alone does not apply the preload. Do not set a machine-wide
   `NODE_OPTIONS` or rewrite a real user's Git configuration to enable isolation.

2. Retain `...qualityRules()` and add the published rule block to the consumer's flat config:

   ```ts
   import { hermeticTestRules } from "@spencer-shadley/repo-quality/hermetic-test-preload/lint";
   // Inside the exported configuration array:
   // ...qualityRules(), ...hermeticTestRules()
   ```

3. For a test that spawns Git, import `buildHermeticTestEnvironment` from
   `@spencer-shadley/repo-quality/hermetic-test-preload`, create a disposable environment,
   and pass its `env` explicitly to each subprocess. Keep fixture repositories under a
   disposable directory and remove that directory after the test. Do not copy the helper
   implementation into the consumer or spread the ambient environment back over its result.

4. A test that deliberately observes real host or network state belongs in a separately
   invoked boundary suite. Its Git-spawning file must declare
   `// @hermetic-boundary reason="specific boundary and why isolation would invalidate it"`.
   This marker permits the lint boundary; it does not disable the preload, authorize a real
   mutation, or make a network test part of the ordinary hermetic suite.

Before landing the consumer migration, run its ordinary tests and lint, then check that an
outside sentinel repository's `.git/config` and a sentinel global Git configuration remain
byte-identical after a test attempts fixture-local and global configuration writes. Retain
the exact kit commit and those results in the consumer's migration receipt. Repo Template's
own `pnpm hermetic-test-preload:selfcheck` covers the helper, sentinel and lint behavior;
`pnpm repo-quality:npm:check` materializes an exact deterministic package tree and verifies
its installed JavaScript exports in a clean npm consumer. A local artifact check does not
claim a new remote artifact/tag was published or that existing consumers adopted it.

### GitHub path publication audit (Fixes #299)

| Subpath | Publication status | Audit result |
|---|---|---|
| `packages/repo-quality` | Published package; documented GitHub `&path:` consumer | npm conformance check above passes; root workspace protocol exposure removed |
| `packages/adoption-shell` | Source/test workspace only; no `package.json` or documented GitHub package path | Not published; no npm package manifest to expose |
| `artifacts/adoption-shell-v2` | Generated artifact projection, not a package path | Not published through `github:...&path:`; no package manifest or consumer spec found |

This audit covers every package/artifact subpath present in this repository; only
`packages/repo-quality` is an externally consumable package.

For pnpm's isolated linker, add the matching `eslint` version as a direct dev dependency too: it
supplies the `eslint` executable used by the required `"lint": "eslint ."` script while the kit
continues to own the rule and plugin policy.

## Defaults (exhaustive)

From `workspace-lint-default` + task-dag proven gate, plus exhaustive core rules:

| Rule | Default |
|------|---------|
| `max-lines` | **500** (skip blank/comment) |
| `max-lines-per-function` | **80** |
| `complexity` | **15** |
| `max-depth` | **4** |
| `max-params` | **5** |
| `max-nested-callbacks` | **4** |
| `sonarjs/cognitive-complexity` | **15** |
| `max-classes-per-file` | **1** |
| Presets | `@eslint/js` recommended, `typescript-eslint` strictTypeChecked, sonarjs recommended, Unicorn unopinionated |
| Extras | eqeqeq, no-eval, prefer-const, require-await, no-duplicate-imports, … |

Tests (`*.test.*`, `e2e/`, `fixtures/`) turn off size/complexity caps.

### Unicorn policy

The kit uses Unicorn's `unopinionated` preset so Unicorn maintains the safety baseline while the
fleet avoids a hand-maintained allowlist. It keeps mutation and bug checks such as
`no-array-sort`, `no-array-reverse`, `no-array-fill-with-reference-type`,
`no-accidental-bitwise-operator`, `no-impossible-length-comparison`,
`no-invalid-argument-count`, `require-array-sort-compare`, `no-unsafe-buffer-conversion`,
`no-xor-as-exponentiation`, and the `no-useless-*` family.

Only these representation-only rules are disabled by the kit: `consistent-compound-words`,
`consistent-existence-index-check`, `consistent-export-decorator-position`, `dom-node-dataset`,
`escape-case`, `import-style`, `number-literal-case`, `numeric-separators-style`,
`text-encoding-identifier-case`, `relative-url-style`, `no-negated-comparison`,
`no-negated-condition`, `prefer-switch`, `prefer-ternary`, and `prefer-top-level-await`.
`switch-case-braces` is not enabled because it is outside Unicorn's unopinionated preset.

## Bootstrap checklist

1. Add the Git dependency above (pin to a reviewed template commit or release tag in production).
2. Copy only the thin `eslint.config.ts` from this template and retain its kit import. ESLint loads TypeScript flat configs via its optional `jiti` peer (or `--flag unstable_native_nodejs_ts_config` on Node with type stripping).
3. Add scripts:
   ```json
   "knip": "node ./node_modules/@spencer-shadley/repo-quality/knip.mjs",
   "lint": "eslint .",
   "secret:dir": "node ./node_modules/@spencer-shadley/repo-quality/secret-scan.mjs dir",
   "lint:baseline": "eslint . --suppress-all",
   "lint:baseline:prune": "eslint . --prune-suppressions",
   "lint:dir-breadth": "node scripts/check-dir-breadth.ts",
   "verify": "pnpm knip && pnpm secret:dir && pnpm lint && node scripts/verify-quality-lint-required.ts && pnpm lint:dir-breadth && …"
   ```
4. Copy `scripts/check-dir-breadth.ts` + `scripts/dir-breadth.json` (mega-dir cap; default **25** source peers per dir).
5. Ensure `verify` runs `pnpm knip`, `pnpm dup`, `pnpm secret:dir`, `pnpm lint`, `node scripts/verify-quality-lint-required.ts`, **and** `lint:dir-breadth`; run `pnpm secret:staged` in the land path and `pnpm secret:history` once during onboarding.
6. If the repo already has large files / wide dirs: baseline once (below) — **new** violations fail.
7. Prefer split over suppress for anything you touch.

## Repo source stock (fleet SLI 30)

The per-file `max-lines` default of **500** is not a repo-total cap. Fleet SLI 30
`repo_source_stock` (owned by `spencer-shadley/code`) warns at **40,000 authored source LOC**
or **200 files**, with a split-trigger at **80,000 LOC** or **400 files**.

Contract: `github.com/spencer-shadley/code` —
`contracts/repo-source-stock-sli.v1.json` and
`docs/delivery-efficiency.md#sli-30-repo_source_stock`.

Measure from the code workspace:

```bash
node --experimental-strip-types tools/usage/sli/repo-source-stock-measure.ts
```

Land policy: fail only when `origin/master` is under the split-trigger and `HEAD` would cross it.
Already-over repos print `SPLIT-SIGNAL` and do not freeze land. Do not add an ESLint rule for
total repo LOC, and do not copy the Code measure/check into this template.

## Waiver / grandfather flow (do not block adding the linter)

Stricter rules land **even when the tree is dirty**. Flow:

1. **Wire the gate** (eslint quality + dir-breadth) into `verify`.
2. **Baseline existing debt** without fixing everything first: `pnpm lint:baseline` → commit
   `eslint-suppressions.json`. The kit rejects inline ESLint configuration, including disable and
   enable comments. JavaScript bootstrap/config boundaries may use an explicit `@stack-waiver` with
   an id and reason; this explains the TypeScript boundary but does not suppress unrelated lint rules.
   - Wide dirs: add allowlist row in `scripts/dir-breadth.json` with `"issue": "https://…/issues/N"`
3. **One GitHub issue per suppressed file** (and one per dir-breadth allowlist path).  
   - Title: `re-enable lint on path/to/file`  
   - **Do not** file a single mega-issue for the whole `eslint-suppressions.json` — that is too large to finish.  
   - Optional index: `eslint-suppressions.issues.json` mapping `path → issue URL`.  
4. **New code** must pass; only grandfathered suppressions may remain until **their** issue closes.

This is the standard path for adding stricter repo rules via linter: **gate first, fix forward via
per-file issues**, never wait for a perfect tree. There is no inline ESLint waiver path.

## Presence gate

`node scripts/verify-quality-lint-required.ts` fails closed when the kit dependency, its config
import, Knip wrapper path, or Betterleaks `secret:dir` wrapper invocation is missing; when a consumer vendors a local `eslint.quality.mjs`
factory; when a copied `knip.json` becomes cycle-policy SSOT; or when a consumer sets
`linterOptions.noInlineConfig: false`. A local `.betterleaks.toml` without a tracked issue URL is
also rejected. Template
self-verify proves the kit package and the thin config import are present. Template consumers SHOULD
migrate from copied factories to the Git dependency before adopting this structural MAJOR change.

## Relationship to user-surface lint

| Gate | Purpose |
|------|---------|
| **user-surface-lint** | No developer/operator strings in user-facing copy |
| **quality-lint** | Small files, complexity, bug patterns |

Both are required for a complete bootstrap. Neither substitutes for the other.

## History

- Intended fleet-wide via AO `initiatives/workspace-lint-default.md` and the repo-quality kit.
- Proven in **task-dag**; the factory now has one Git-consumable source of truth instead of copies.

## Docs-only simpleDiff gate (RT#422)

`@spencer-shadley/repo-quality/docs-only-gate` is the canonical dependency-free
Markdown-only LocalCi `simpleDiff` gate. Leaf repositories should invoke the published
package (or template-projected `docs-only-simple-diff.json`) instead of maintaining a
local `scripts/docs-only-gate.ts` copy.

Policy: non-empty changed paths, Markdown-only, readable/non-empty files, and the three
`AGENTS.md` charter headings (Mission / Responsibilities / Non-responsibilities) when
that file is in the changed set.


## Hermetic root lifetime and cache data

The CLI #2961 normal-factory control exposed a real boundary: a test can exit after
its actual native owner returned UNKNOWN, while an external writer still targets
the disposable root. Creator PID death does not prove that writer scope closed.

buildHermeticTestEnvironment now records the actual created directory generation.
Use runWithHermeticRootCommand(root, run, classify) around synchronous external
writer launches. It persists pending state BEFORE calling run, passes the exact
original returned object to the consumer canonical native classifier, and clears
only that operation on real settled Linux-subreaper/Windows-job evidence. This
package does not implement a native classifier. A boolean or marker JSON is not a
substitute. Classify BEFORE injecting negative evidence views in fixture controls.
Throw/UNKNOWN is sticky, blocks subsequent launches and has no reset-to-green API.

For a concurrent native writer, use runWithHermeticRootCommandAsync(root, run,
classify) instead. It uses the same creator map and pending fence; run returns the
actual completion promise. Select the starter and canonical classifier from ONE
normal public CLI owner module before launch. For its public startOwnedCommand,
return handle.result directly and classify that exact original SpawnResult before
business projections. A readiness file, cancel request, worker exit DTO or PID
absence is not completion evidence. The synchronous port still refuses Promises.

The concrete consumer is Code's concurrent install-generation file-holder test:
keep its Windows FileShare.Read denial and overlap with refresh, but release via
a private nonce file within the original deadline. The worker's stdin is not an
interactive release channel. Join actual completion in finally and let UNKNOWN
retain the root. This package's async units are accounting controls, not native
proof; Code's normal declared CLI graph must separately qualify the genuine
holder, cancellation/UNKNOWN/throw and cleanup behavior before adoption.

Use removeOwnedHermeticRoot instead of independent recursive removal. It refuses
pending, retained, unreadable or replaced roots, and boundedly checks direct child
entries at the declared root, root/tmp and root/agents-temp/tmp boundaries without
following links. Other descendant launches require the parent native fence. ANY
surviving hermetic child marker is a veto;
its JSON cannot authorize parent removal. Register a parent test-run root through
the same builder, and let this owner perform both explicit and exit cleanup.
Normal settled children remove themselves before the parent cleanup proceeds.

The old dead-PID sweep entry remains compatible but returns zero: foreign/legacy
marker data cannot reconstruct native closure after creator loss. This change
does not recover retained disk artifacts. Recovery needs independent actual owner
evidence; there is no new collector or generic authority registry.

The cache API checks byte identity and placement; it does not itself prove that
caller-supplied snapshot data contains no credentials or installed dependency
graph. The actual normal acquisition callback/provenance must establish that.

For a fixture that genuinely needs locked private Git packages, its normal runner
may acquire them once BEFORE applying credential-denied preloads, using the actual
normal frozen package manager and a fresh owned store. Bind source dependency
inputs, exact manager/Node/platform/host and full ordinary cache-byte inventory via
captureHermeticPnpmStore. Then restoreHermeticPnpmStore copies only that genuine
cache data into a newly created, observed-empty hermetic store, verifies both
source and target seals, and retains partial/unknown targets. A failed restore
does not adopt or mutate the source owner: the normal runner that actually created
the acquisition root must retain it on consumer failure/UNKNOWN. This is data
provenance, never native proof. Normal PNPM still installs the actual locked graph
and runs its real scripts. Do not copy installed node_modules, handwrite packages,
restore host HOME/credentials, or select an external store behind the owner.
Cache target contents may later gain legitimate PNPM metadata; capture the actual
post-install state rather than claiming its initial whole-store seal persisted.

Consumer adoption is explicit: refresh the ordinary Git package dependency and
normal lock, import the lifecycle API through the public hermetic helper/preload
entry, and update each independent remover. Template generation does not silently
rewrite or activate consumer repositories.
