// @generated from hermetic-test-preload/preload.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * Node --import entry: scrub process.env for hermetic tests (code#6081).
 *
 *   node --import @spencer-shadley/repo-quality/hermetic-test-preload …
 *   node --experimental-strip-types --import ./node_modules/@spencer-shadley/repo-quality/hermetic-test-preload/preload.ts …
 */
import { tmpdir } from "node:os";
import { applyHermeticTestEnvironment, sweepDeadHermeticRoots } from "./env.mjs";
import { PRELOAD_PREFIX } from "./lifetime.mjs";
// Reclaim roots whose test process was killed before its exit hook ran, including the builder's default prefix
// (code#13858).
for (const prefix of [PRELOAD_PREFIX, "fleet-hermetic-test-"])
    sweepDeadHermeticRoots(tmpdir(), prefix);
export const HERMETIC_TEST_ROOT = applyHermeticTestEnvironment({ prefix: PRELOAD_PREFIX });
export { HERMETIC_OWNER_MARKER, HERMETIC_SWEEP_MIN_AGE_MS, isHermeticOwner, sweepDeadHermeticRoots, removeOwnedHermeticRoot, retainHermeticRoot, runWithHermeticRootCommand, runWithHermeticRootCommandAsync, captureHermeticPnpmStore, restoreHermeticPnpmStore, applyHermeticTestEnvironment, buildHermeticTestEnvironment, hermeticEnvironmentSummary, hermeticGlobalGitConfigText, isHermeticStripKey, } from "./env.mjs";
