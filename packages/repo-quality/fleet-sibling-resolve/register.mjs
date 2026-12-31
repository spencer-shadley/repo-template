// @stack-waiver id=repo-quality-sibling-resolve-mjs reason="Node --import hook that consumers load by path, possibly from an installed copy where Node cannot strip types."
/** M2 (code#18402): resolve fleet packages to sibling source. Opt in with `node --import <this file>`. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// package name -> [repo, directory in repo]. `@spencer-shadley/<repo>` needs no row.
const PACKAGES = {
  "@spencer-shadley/repo-quality": ["repo-template", "packages/repo-quality"],
  "@spencer-shadley/land-gate": ["agent-orchestrator", "lib/land-gate/runner"],
  "@repo-template/adoption-shell": ["repo-template", ""],
  "@fleet-registry/kernel": ["fleet-registry", ""],
  "@fleet-host-runtime/prospective-capacity": ["fleet-host-runtime", "packages/prospective-capacity"],
  "@model-gateway/contracts": ["model-gateway", "packages/contracts"],
  "@model-gateway/core": ["model-gateway", "packages/gateway-core"],
  "@model-gateway/testing": ["model-gateway", "packages/testing"],
  "@model-gateway/provider-native-adapters": ["model-gateway", "packages/provider-native-adapters"],
  "@model-router/contracts": ["model-router", "packages/contracts"],
  "@fleet/custody": ["agent-orchestrator", "packages/fleet-custody"],
  "@fleet/issue-lease": ["agent-orchestrator", "packages/fleet-issue-lease"],
  "agent-review-evidence": ["agent-review", ""],
  ...Object.fromEntries(["agent-orchestrator", "fleet-control-plane", "fleet-host-runtime", "github-gateway", "model-router", "pool-pacing", "pool-telemetry"].map((name) => [name, [name, ""]])),
};
// The checkout holding this hook, whatever its folder is called.
const ownCheckout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const isFile = (file) => existsSync(file) && statSync(file).isFile();
const notFound = (message) => Object.assign(new Error(`fleet-sibling-resolve: ${message}`), { code: "ERR_MODULE_NOT_FOUND" });

/** `directory`'s parent, only in a `repos/infra` layout: the flat worktree root holds unrelated leftovers (cli-wrappers#6555). */
function infraParent(directory) {
  const parent = path.dirname(directory);
  return parent.endsWith(under(path.sep, "repos", "infra")) ? parent : undefined;
}

// A caller may replace Array.prototype methods (#630), and `for...of`, spread and destructuring use Symbol.iterator.
// Every helper on the resolution path therefore walks indexes and never calls an Array method.
/** `path.join` without Array methods: Node's own join calls Array.prototype.push, which a caller may replace (#630). */
function under(...parts) {
  let joined = "";
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] === "") continue;
    joined = joined === "" ? parts[i] : `${joined.replace(/[\\/]+$/, "")}${path.sep}${parts[i].replace(/^[\\/]+/, "")}`;
  }
  return joined;
}
/** Appends `items` to `target` by index. */
function appendAll(target, items) {
  for (let i = 0; i < items.length; i += 1) target[target.length] = items[i];
  return target;
}
function hasCondition(conditions, wanted) {
  for (let i = 0; i < conditions.length; i += 1) if (conditions[i] === wanted) return true;
  return false;
}

/** The importing package's directory when it imports itself by name; an installed copy must not be swapped for a checkout. */
function selfDirectory(name, parentURL) {
  if (!parentURL?.startsWith("file:")) return;
  let directory = path.dirname(fileURLToPath(parentURL));
  while (!isFile(under(directory, "package.json"))) {
    if (directory === path.dirname(directory)) return;
    directory = path.dirname(directory);
  }
  if (JSON.parse(readFileSync(under(directory, "package.json"), "utf8")).name === name) return directory;
}

function packageDirectory(name, location) {
  const repo = location[0];
  const directory = location[1];
  const { FLEET_SIBLING_ROOT, FLEET_CODE_ROOT, CODE_ROOT } = process.env;
  const codeRoot = FLEET_CODE_ROOT || CODE_ROOT;
  const rootCandidates = [FLEET_SIBLING_ROOT, infraParent(process.cwd()), codeRoot && under(codeRoot, "repos", "infra"), infraParent(ownCheckout)];
  const roots = [];
  for (let i = 0; i < rootCandidates.length; i += 1) if (rootCandidates[i]) roots[roots.length] = rootCandidates[i];
  const checkouts = [];
  for (let i = 0; i < roots.length; i += 1) checkouts[checkouts.length] = under(roots[i], repo);
  if (repo === "repo-template") checkouts[checkouts.length] = ownCheckout;
  let searched = "";
  for (let i = 0; i < roots.length; i += 1) searched += (i === 0 ? "" : ", ") + roots[i];
  for (let i = 0; i < checkouts.length; i += 1) {
    const candidate = under(checkouts[i], directory);
    if (isFile(under(candidate, "package.json"))) return candidate;
  }
  throw notFound(`no sibling checkout of ${repo} for ${name}; searched ${searched}`);
}

function pick(target, conditions) {
  if (typeof target !== "object" || target === null) return target;
  const keys = Object.keys(target);
  for (let i = 0; i < keys.length; i += 1) {
    if (keys[i] === "default" || hasCondition(conditions, keys[i])) return pick(target[keys[i]], conditions);
  }
}

function exportTarget({ exports, main }, subpath, conditions) {
  if (exports === undefined) return subpath === "." ? (main ?? "index.js") : subpath;
  const map = typeof exports === "string" || !Object.keys(exports)[0]?.startsWith(".") ? { ".": exports } : exports;
  if (Object.hasOwn(map, subpath)) return pick(map[subpath], conditions);
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const parts = key.split("*", 2);
    const head = parts[0];
    const tail = parts[1];
    if (tail === undefined || !subpath.startsWith(head) || !subpath.endsWith(tail)) continue;
    return pick(map[key], conditions)?.replaceAll("*", subpath.slice(head.length, subpath.length - tail.length));
  }
}

// §42 code#18402 / code#18544 (expires 2027-01-15). Retire candidates and resolveRelativeTsFallback
// per package once normal sibling discovery, declared exports and transitive imports work as written.
/** Source files a declared target may stand for. Prefer an existing `dist/` build so unmigrated packages stay off strip-only TS source. */
function candidates(target) {
  const relative = path.posix.normalize(target);
  const built = /^(dist|artifacts\/adoption-shell-v2)\//.exec(relative)?.[0];
  const rest = built ? relative.slice(built.length) : relative;
  let bases = [rest];
  if (built === "dist/") bases = [rest, `src/${rest}`, `scripts/${rest}`];
  else if (built) bases = [`packages/adoption-shell/src/${rest}`];
  const resolved = [];
  for (let i = 0; i < bases.length; i += 1) {
    const base = bases[i];
    const stem = /\.(mjs|js)$/.test(base) ? base.replace(/\.(mjs|js)$/, "") : undefined;
    const sources = stem === undefined ? [] : [`${stem}.ts`, `${stem}.mts`];
    appendAll(resolved, sources);
    if (!(built && stem !== undefined)) resolved[resolved.length] = base;
  }
  return built === "dist/" ? appendAll([relative], resolved) : resolved;
}

// This hook sees every import, and a caller may have replaced Array methods (#630): a specifier that is
// passed through must not touch any, so the package name comes from a regex.
function resolveFleetSpecifier(specifier, parentURL, conditions) {
  const name = /^(?:@[^/]*\/)?[^/]*/.exec(specifier)[0];
  const location = (Object.hasOwn(PACKAGES, name) ? PACKAGES[name] : undefined) ?? (name.startsWith("@spencer-shadley/") ? [name.slice("@spencer-shadley/".length), ""] : undefined);
  if (!location) return;
  const directory = selfDirectory(name, parentURL) ?? packageDirectory(name, location);
  const subpath = `.${specifier.slice(name.length)}`;
  const target = exportTarget(JSON.parse(readFileSync(under(directory, "package.json"), "utf8")), subpath, conditions);
  let file;
  if (typeof target === "string") {
    const options = candidates(target);
    for (let i = 0; i < options.length && file === undefined; i += 1) {
      const candidate = under(directory, options[i]);
      if (isFile(candidate)) file = candidate;
    }
  }
  if (!file) throw notFound(`${specifier} has no source for subpath "${subpath}" in ${directory}`);
  return pathToFileURL(file).href;
}

/** NodeNext relative `.js`/`.mjs`/`.cjs` imports inside redirected `.ts` source resolve to sibling TS source when no JS file exists. */
function resolveRelativeTsFallback(specifier, parentURL, conditions) {
  if (!parentURL?.startsWith("file:")) return;
  const match = /^(\.\.?\/[^?#]+)\.(m?js|cjs)([?#].*)?$/.exec(specifier);
  if (!match) return;
  const parentPath = fileURLToPath(parentURL);
  if (!/\.(?:[cm]?ts)$/.test(parentPath)) return;
  const literal = path.resolve(path.dirname(parentPath), `${match[1]}.${match[2]}`);
  if (isFile(literal)) return;
  const stem = literal.slice(0, -(match[2].length + 1));
  const preferred = `${stem}${match[2] === "mjs" ? ".mts" : match[2] === "cjs" ? ".cts" : ".ts"}`;
  const other = `${stem}${match[2] === "js" ? ".mts" : ".ts"}`;
  const found = isFile(preferred) ? preferred : isFile(other) ? other : undefined;
  if (!found) return;
  const suffix = hasCondition(conditions, "require") ? "" : (match[3] ?? "");
  return `${pathToFileURL(found).href}${suffix}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = resolveFleetSpecifier(specifier, context.parentURL, context.conditions) ?? resolveRelativeTsFallback(specifier, context.parentURL, context.conditions);
    if (url === undefined) return nextResolve(specifier, context);
    // require() (which jiti uses for eslint.config.ts) takes a path, not a file URL.
    return nextResolve(hasCondition(context.conditions, "require") ? fileURLToPath(url) : url, context);
  },
});
