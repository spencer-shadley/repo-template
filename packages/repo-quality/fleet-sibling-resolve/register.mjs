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
  return parent.endsWith(path.join(path.sep, "repos", "infra")) ? parent : undefined;
}

/** The importing file's own package directory. */
function importerDirectory(parentURL) {
  if (!parentURL?.startsWith("file:")) return;
  let directory = path.dirname(fileURLToPath(parentURL));
  while (!isFile(path.join(directory, "package.json"))) {
    if (directory === path.dirname(directory)) return;
    directory = path.dirname(directory);
  }
  return directory;
}

function packageDirectory(name, [repo, directory], importer) {
  // A package that imports itself by name stays inside its own copy; an installed copy must not be swapped for a checkout.
  if (importer && JSON.parse(readFileSync(path.join(importer, "package.json"), "utf8")).name === name) return importer;
  const { FLEET_SIBLING_ROOT, FLEET_CODE_ROOT, CODE_ROOT } = process.env;
  const codeRoot = FLEET_CODE_ROOT || CODE_ROOT;
  const roots = [FLEET_SIBLING_ROOT, infraParent(process.cwd()), importer && infraParent(importer), codeRoot && path.join(codeRoot, "repos", "infra"), infraParent(ownCheckout)].filter(Boolean);
  const checkouts = roots.map((root) => path.join(root, repo));
  if (repo === "repo-template") checkouts.push(ownCheckout);
  const found = checkouts.map((checkout) => path.join(checkout, directory)).find((candidate) => isFile(path.join(candidate, "package.json")));
  if (!found) throw notFound(`no sibling checkout of ${repo} for ${name}; searched ${roots.join(", ")}`);
  return found;
}

function pick(target, conditions) {
  if (typeof target !== "object" || target === null) return target;
  const key = Object.keys(target).find((condition) => condition === "default" || conditions.includes(condition));
  if (key !== undefined) return pick(target[key], conditions);
}

function exportTarget({ exports, main }, subpath, conditions) {
  if (exports === undefined) return subpath === "." ? (main ?? "index.js") : subpath;
  const map = typeof exports === "string" || !Object.keys(exports)[0]?.startsWith(".") ? { ".": exports } : exports;
  if (Object.hasOwn(map, subpath)) return pick(map[subpath], conditions);
  for (const [key, value] of Object.entries(map)) {
    const [head, tail] = key.split("*", 2);
    if (tail === undefined || !subpath.startsWith(head) || !subpath.endsWith(tail)) continue;
    return pick(value, conditions)?.replaceAll("*", subpath.slice(head.length, subpath.length - tail.length));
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
  const resolved = bases.flatMap((base) => {
    const stem = /\.(mjs|js)$/.test(base) ? base.replace(/\.(mjs|js)$/, "") : undefined;
    const sources = stem === undefined ? [] : [`${stem}.ts`, `${stem}.mts`];
    return built && stem !== undefined ? sources : [...sources, base];
  });
  return built === "dist/" ? [relative, ...resolved] : resolved;
}

// This hook sees every import, and a caller may have replaced Array methods (#630): a specifier that is
// passed through must not touch any, so the package name comes from a regex.
function resolveFleetSpecifier(specifier, parentURL, conditions) {
  const name = /^(?:@[^/]*\/)?[^/]*/.exec(specifier)[0];
  const location = (Object.hasOwn(PACKAGES, name) ? PACKAGES[name] : undefined) ?? (name.startsWith("@spencer-shadley/") ? [name.slice("@spencer-shadley/".length), ""] : undefined);
  if (!location) return;
  const directory = packageDirectory(name, location, importerDirectory(parentURL));
  const subpath = `.${specifier.slice(name.length)}`;
  const target = exportTarget(JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")), subpath, conditions);
  const file = typeof target === "string" ? candidates(target).map((item) => path.join(directory, item)).find(isFile) : undefined;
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
  const suffix = conditions.indexOf("require") !== -1 ? "" : (match[3] ?? "");
  return `${pathToFileURL(found).href}${suffix}`;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = resolveFleetSpecifier(specifier, context.parentURL, context.conditions) ?? resolveRelativeTsFallback(specifier, context.parentURL, context.conditions);
    if (url === undefined) return nextResolve(specifier, context);
    // require() (which jiti uses for eslint.config.ts) takes a path, not a file URL.
    return nextResolve(context.conditions.indexOf("require") !== -1 ? fileURLToPath(url) : url, context);
  },
});
