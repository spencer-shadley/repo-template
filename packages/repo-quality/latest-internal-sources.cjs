/**
 * Shared copy of the first-party latest-sources pnpm hook (code#7739).
 * Survivor lives in @spencer-shadley/repo-quality. ownsLockfile also treats a
 * checkout whose pnpm-workspace.yaml names this hook as the owner, matching
 * agent-orchestrator's drifted copy.
 */
/**
 * @stack-waiver id=pnpm9-commonjs-hook reason="The standalone pnpm 9 Node 18 executable requires this hook as CommonJS before a TypeScript loader exists."
 * pnpm 9 loads global hooks with CommonJS, including its standalone Node 18
 * executable. This entrypoint must therefore run without a TypeScript loader.
 * Forget only fleet-internal resolutions; retain registry/third-party evidence.
 */
/** Resolve the repository identity of a Git dependency that follows the default branch. */
function floatingGitSource(spec) {
  if (typeof spec !== "string") return;
  const [source, fragment, extraFragment] = spec.split("#", 3);
  if (extraFragment !== undefined) return;
  if (fragment !== undefined) {
    const refs = fragment.split("&").filter(selector => !/^path:.+$/u.test(selector));
    if (refs.length > 1 || (refs.length === 1 && refs[0] !== "master")) return;
  }
  return /^github:([a-z0-9_.-]+\/[a-z0-9_.-]+)$/iu.exec(source)?.[1]
    ?? /^git\+https:\/\/github\.com\/(spencer-shadley\/[a-z0-9_.-]+?)(?:\.git)?$/iu.exec(source)?.[1];
}

function isInternalFloatingSpec(spec) {
  return floatingGitSource(spec)?.toLowerCase().startsWith("spencer-shadley/") ?? false;
}

function visitInternalResolutions(lockfile, visit, isInternal = isInternalFloatingSpec) {
  for (const importer of Object.values(lockfile.importers || {})) {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      for (const [name, dependency] of Object.entries(importer[field] || {})) {
        // pnpm's in-memory lockfile separates specifiers from resolved versions.
        // Also accept the serialized v9 shape for fixtures and receipt consumers.
        const specifier = importer.specifiers?.[name] ?? dependency.specifier ?? "";
        if (isInternal(specifier)) visit(importer[field], name, dependency);
      }
    }
  }
}

function forgetInternalResolutions(lockfile, isInternal) {
  visitInternalResolutions(lockfile, (dependencies, name) => { delete dependencies[name]; }, isInternal);
}

// pnpm 9's preResolution context omits the effective install options. Explicit
// frozen requests must leave the evidence intact for pnpm's own validation.
function isFrozenInstall(argv = process.argv, env = process.env) {
  let frozen = /^(true|1)$/iu.test(env.npm_config_frozen_lockfile || "");
  for (const arg of argv.slice(2)) {
    if (arg === "--frozen-lockfile" || arg === "--frozen-lockfile=true") frozen = true;
    if (arg === "--no-frozen-lockfile" || arg === "--frozen-lockfile=false") frozen = false;
  }
  return frozen;
}

// pnpm 9 and 11 prepare a Git dependency through the synthetic "<pm>-install"
// lifecycle. That build must consume the dependency's committed source closure,
// even when its own .npmrc opts ordinary checkout installs into latest sources.
// pnpm 11 no longer forwards the parent's frozen option to this nested command.
function isDependencyPreparation(env = process.env) {
  return /^(?:pnpm|npm|yarn)-install$/u.test(env.npm_lifecycle_event || "");
}

// The cloud session-start hook names this file in the environment so the nested `pnpm install` that
// prepares a git-hosted package loads it too (code#10236). That nested install belongs to another repo:
// a checkout owns its lockfile when .npmrc opts into a global pnpmfile or pnpm-workspace.yaml names this hook.
async function ownsLockfile(lockfileDir) {
  if (!lockfileDir) return true;
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try {
    const config = await readFile(join(lockfileDir, ".npmrc"), "utf8");
    if (config.split("\n").some(line => {
      const separator = line.indexOf("=");
      return separator !== -1 && line.slice(0, separator).trim() === "global-pnpmfile";
    })) return true;
  } catch {
    // Fall through to workspace declaration.
  }
  try {
    const workspace = await readFile(join(lockfileDir, "pnpm-workspace.yaml"), "utf8");
    return workspace.includes("latest-internal-sources");
  } catch {
    return false;
  }
}

// code#10236: a cloud egress proxy can refuse codeload.github.com tarballs (403) while serving git.
// The lockfile keeps its codeload resolution; a failed fetch is retried for the same commit through
// pnpm's own git fetcher, which authenticates through the configured git credential helper.
const CODELOAD = /^https:\/\/codeload\.github\.com\/([^/]+)\/([^/]+)\/tar\.gz\/([0-9a-f]{40})$/u;

function gitResolutionFor(resolution) {
  const match = CODELOAD.exec(resolution?.tarball || "");
  if (!match) return null;
  const [, owner, repo, commit] = match;
  const git = { type: "git", repo: `https://github.com/${owner}/${repo}.git`, commit };
  return resolution.path ? { ...git, path: resolution.path } : git;
}

async function fetchViaGitOnFailure(fetchers, cafs, resolution, opts) {
  try {
    return await fetchers.gitHostedTarball(cafs, resolution, opts);
  } catch (error) {
    const git = gitResolutionFor(resolution);
    if (!git) throw error;
    console.warn(`latest-internal-sources: ${resolution.tarball} failed (${error.message}); fetching ${git.repo}#${git.commit} through git`);
    return fetchers.git(cafs, git, opts);
  }
}

// code#17334: pnpm 12 fetches an integrity-bearing locked codeload archive natively, and a cloud egress
// proxy can refuse it (403) for repositories the session has not attached, while serving git. Its custom
// fetcher cannot recover: pnpm refuses to delegate a locked integrity to git. Lock the same commit (and
// subdirectory) through git before fetching instead. Transport only: every lockfile, owned or foreign.
function lockCodeloadThroughGit(lockfile) {
  for (const snapshot of Object.values(lockfile?.packages || {})) {
    if (snapshot?.resolution?.integrity == null) continue;
    const git = gitResolutionFor(snapshot.resolution);
    if (git) snapshot.resolution = git;
  }
}

// Native pnpm runs preResolution and its resolvers in a Node worker without CLI
// argv. Never invalidate its lock in preResolution: only pnpm knows whether the
// install is frozen. Its shouldRefreshResolution callback runs only when mutable.
const refreshablePackages = new Set();

module.exports = {
  floatingGitSource,
  isInternalFloatingSpec,
  forgetInternalResolutions,
  isFrozenInstall,
  isDependencyPreparation,
  ownsLockfile,
  gitResolutionFor,
  lockCodeloadThroughGit,
  fetchViaGitOnFailure,
  hooks: {
    async updateConfig(config) {
      if (process.argv[1] || isDependencyPreparation() || !await ownsLockfile(config.lockfileDir)) return config;
      // The repeat-install shortcut bypasses resolvers even when upstream Git moved.
      return { ...config, optimisticRepeatInstall: false };
    },
    async preResolution({ wantedLockfile, lockfileDir }) {
      refreshablePackages.clear();
      lockCodeloadThroughGit(wantedLockfile);
      if (isDependencyPreparation() || !await ownsLockfile(lockfileDir)) return;
      if (process.argv[1]) {
        if (!isFrozenInstall()) forgetInternalResolutions(wantedLockfile);
        return;
      }
      visitInternalResolutions(wantedLockfile, (_dependencies, name, dependency) => {
        // Snapshot peer suffixes are absent from the package key pnpm gives the resolver.
        const version = (dependency.version ?? dependency).split("(", 1)[0];
        refreshablePackages.add(`${name}@${version}`);
      });
    },
    // pnpm 9 custom fetcher shape.
    fetchers: {
      gitHostedTarball: ({ defaultFetchers }) => (cafs, resolution, opts) =>
        fetchViaGitOnFailure(defaultFetchers, cafs, resolution, opts),
    },
  },
  resolvers: [{ shouldRefreshResolution: depPath => refreshablePackages.has(depPath) }],
  // pnpm 11 custom fetcher shape.
  fetchers: [{
    // A locked archive integrity cannot be verified after delegating to git (pnpm 12 refuses with
    // ERR_PNPM_PACKAGE_MANAGER_CUSTOM_FETCHER_FAILED); preResolution relocks those through git.
    canFetch: (_packageId, resolution) => resolution?.integrity == null && gitResolutionFor(resolution) != null,
    fetch(cafs, resolution, opts, fetchers) {
      // Native pnpm's hook worker can delegate a resolution without callable fetchers.
      if (typeof fetchers?.gitHostedTarball !== "function" || typeof fetchers.git !== "function") {
        return { delegate: gitResolutionFor(resolution) };
      }
      return fetchViaGitOnFailure(fetchers, cafs, resolution, opts);
    },
  }],
};
