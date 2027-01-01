import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  CONTRACT_ID,
  CONTRACT_VERSION,
  ENVELOPE_DIGEST_ALGORITHM,
  RELEASE_RECEIPT_KIND,
  SCHEMA_DIGESTS,
  SCHEMA_IDS,
  sha256Bytes,
  sha256CanonicalJson,
  validateArtifactManifestV2,
  validateCapabilityBundleRegistryV2,
  validateMaterializerInputV2,
  validateMaterializerOutputManifestV2,
  validateTemplateReleaseReceiptV1,
  validateVerificationReceiptV2,
  type ArtifactManifest,
  type FileClosureRow,
  type SchemaClosureRow,
} from "../packages/adoption-shell/src/index.ts";
import { scanPublicCode } from "./artifact-policy.ts";
import { generateContractFixtures } from "./generate-contract-fixtures.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifactRoot = path.join(root, "artifacts", "adoption-shell-v2");
const manifestPath = path.join(artifactRoot, "artifact-manifest.json");
const buildConfigPath = path.join(root, ".adoption-shell-build.json");
const sourceRoot = path.join(root, "packages", "adoption-shell", "src");
const contractRoot = path.join(root, "contracts", "adoption-shell-v2");
const contractPrefix = "contracts/adoption-shell-v2";
const sourcePrefix = "packages/adoption-shell/src";
const SCHEMA_FILES = [
  "artifact-manifest.schema.json",
  "capability-bundle.schema.json",
  "delivery-declaration.schema.json",
  "delivery-event.schema.json",
  "materializer-input.schema.json",
  "materializer-output-manifest.schema.json",
  "release-payload-set.schema.json",
  "template-release-receipt.schema.json",
  "verification-receipt.schema.json",
] as const;
const PORTABLE_CAPABILITY_PATHS = [
  ".user-surface-lint.json",
  ".user-surface-lint.schema.json",
  "tests/fixtures/user-surface-lint/allowlisted/config.json",
  "tests/fixtures/user-surface-lint/allowlisted/src/messages.js",
  "tests/fixtures/user-surface-lint/bad/config.json",
  "tests/fixtures/user-surface-lint/bad/src/messages.js",
  "tests/fixtures/user-surface-lint/declared-none/config.json",
  "tests/fixtures/user-surface-lint/empty/config.json",
  "tests/fixtures/user-surface-lint/error-codes/config.json",
  "tests/fixtures/user-surface-lint/error-codes/src/messages.js",
  "tests/fixtures/user-surface-lint/good/config.json",
  "tests/fixtures/user-surface-lint/good/src/messages.js",
  "tests/fixtures/user-surface-lint/regex-leak/config.json",
  "tests/fixtures/user-surface-lint/regex-leak/src/messages.js",
  "tests/fixtures/user-surface-lint/regex-safe/config.json",
  "tests/fixtures/user-surface-lint/regex-safe/src/messages.js",
  "tests/fixtures/user-surface-lint/source-leak/config.json",
  "tests/fixtures/user-surface-lint/source-leak/src/messages.js",
] as const;
const QUALITY_LINT_ARTIFACT_PATHS = [
  "docs/QUALITY-LINT.md",
  "eslint.config.ts",
  "local-ci.json",
  "scripts/verify-quality-lint-required.ts",
] as const;
const LOCAL_CI_V2_ARTIFACT_PATHS = [
  "contracts/local-ci/v2/fixtures/invalid-duplicate-command-id.json",
  "contracts/local-ci/v2/fixtures/invalid-extra-effect.json",
  "contracts/local-ci/v2/fixtures/invalid-incomplete-env.json",
  "contracts/local-ci/v2/fixtures/invalid-malformed.json",
  "contracts/local-ci/v2/fixtures/invalid-missing-field.json",
  "contracts/local-ci/v2/fixtures/invalid-no-authoritative-gate.json",
  "contracts/local-ci/v2/fixtures/invalid-unsupported-version.json",
  "contracts/local-ci/v2/fixtures/legacy-invalid-v1.json",
  "contracts/local-ci/v2/fixtures/legacy-model-gateway-v1.json",
  "contracts/local-ci/v2/fixtures/legacy-repo-factory-v1.json",
  "contracts/local-ci/v2/fixtures/valid-local-ci-v2.json",
  "contracts/local-ci/v2/local-ci-contract-v2.schema.json",
] as const;
const LOCAL_CI_V3_ARTIFACT_PATHS = [
  "contracts/local-ci/v3/fixtures/invalid-detection-proof-conflict.json",
  "contracts/local-ci/v3/fixtures/invalid-detection-proof-empty-exempt.json",
  "contracts/local-ci/v3/fixtures/invalid-duplicate-command-id.json",
  "contracts/local-ci/v3/fixtures/invalid-extra-effect.json",
  "contracts/local-ci/v3/fixtures/invalid-incomplete-env.json",
  "contracts/local-ci/v3/fixtures/invalid-malformed.json",
  "contracts/local-ci/v3/fixtures/invalid-missing-detection-proof.json",
  "contracts/local-ci/v3/fixtures/invalid-missing-field.json",
  "contracts/local-ci/v3/fixtures/invalid-no-authoritative-gate.json",
  "contracts/local-ci/v3/fixtures/invalid-unsupported-version.json",
  "contracts/local-ci/v3/fixtures/legacy-local-ci-v2.json",
  "contracts/local-ci/v3/fixtures/valid-local-ci-v3.json",
  "contracts/local-ci/v3/local-ci-contract-v3.schema.json",
  "contracts/local-ci/v3/local-ci-outcome-v1.schema.json",
] as const;
const PRODUCT_SLI_PROBE_ARTIFACT_PATHS = [
  "contracts/product-sli-probe/v1/fixtures/invalid-destructive-effect.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-duplicate-id.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-missing-required.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-path-escape.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-shell-injection.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-spend-effect.json",
  "contracts/product-sli-probe/v1/fixtures/invalid-unsupported-version.json",
  "contracts/product-sli-probe/v1/fixtures/report-only-probe.json",
  "contracts/product-sli-probe/v1/fixtures/valid-gmail-read-only.json",
  "contracts/product-sli-probe/v1/fixtures/valid-sharingan-read-only.json",
  "contracts/product-sli-probe/v1/product-sli-observation.schema.json",
  "contracts/product-sli-probe/v1/product-sli-probe.example.json",
  "contracts/product-sli-probe/v1/product-sli-probe.schema.json",
] as const;
const PROOF_OF_DETECTION_ARTIFACT_PATHS = [
  "scripts/proof-of-detection/reference-detectors/fixtures/dark-hex.css",
  "scripts/proof-of-detection/reference-detectors/fixtures/dark-rgb.css",
  "scripts/proof-of-detection/reference-detectors/fixtures/light.css",
  "scripts/proof-of-detection/reference-detectors/theme-dual-mode-lint.ts",
  "scripts/proof-of-detection/run-meta-gate.ts",
  "scripts/check-runtime-artifact-registry.ts",
  ".runtime-artifact-registry.json",
  ".runtime-artifact-registry.schema.json",
] as const;
const PRODUCT_OVERLAY_ARTIFACT_PATHS = [
  "contracts/product-overlay/v1/component-registry.overlay.schema.json",
  "contracts/product-overlay/v1/fixtures/invalid-dormant-no-revisit.json",
  "contracts/product-overlay/v1/fixtures/invalid-mutable-branch-provenance.json",
  "contracts/product-overlay/v1/fixtures/invalid-not-targeted-no-rationale.json",
  "contracts/product-overlay/v1/fixtures/invalid-role.json",
  "contracts/product-overlay/v1/fixtures/valid-component-registry-overlay.json",
  "contracts/product-overlay/v1/fixtures/valid-product-overlay.json",
  "contracts/product-overlay/v1/fixtures/valid-technology-registry-overlay.json",
  "contracts/product-overlay/v1/product-overlay.schema.json",
  "contracts/product-overlay/v1/technology-registry.overlay.schema.json",
] as const;
const REPOSITORY_SHAPE_ARTIFACT_PATHS = [
  "contracts/repository-shape/v1/fixtures/invalid-profile-declared-scripts-map.json",
  "contracts/repository-shape/v1/fixtures/invalid-profile-missing-identity.json",
  "contracts/repository-shape/v1/fixtures/invalid-profile-wrong-contract-id.json",
  "contracts/repository-shape/v1/fixtures/invalid-turbo-cache-type.json",
  "contracts/repository-shape/v1/fixtures/invalid-turbo-inputs-type.json",
  "contracts/repository-shape/v1/fixtures/invalid-turbo-persistent-type.json",
  "contracts/repository-shape/v1/fixtures/valid-monorepo-profile.json",
  "contracts/repository-shape/v1/fixtures/valid-turbo.json",
  "contracts/repository-shape/v1/repository-shape.schema.json",
  "contracts/repository-shape/v1/turbo.schema.json",
] as const;
const TEST_HARNESS_ARTIFACT_PATHS = [
  "contracts/test-harness/v1/fixtures/invalid-test-harness.json",
  "contracts/test-harness/v1/fixtures/valid-vitest-harness.json",
  "contracts/test-harness/v1/test-harness.schema.json",
] as const;

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCallable(value: unknown): value is (input: unknown) => unknown {
  return typeof value === "function";
}

function portable(rootPath: string, filePath: string): string {
  return path.relative(rootPath, filePath).split(path.sep).join("/");
}

function listFiles(rootPath: string): readonly string[] {
  if (!fs.existsSync(rootPath)) return [];
  const output: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const resolved = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(resolved);
      else if (entry.isFile()) output.push(portable(rootPath, resolved));
    }
  };
  visit(rootPath);
  return output.sort(compare);
}

function bytes(filePath: string): Uint8Array {
  return fs.readFileSync(filePath);
}

function closureRow(
  contentRoot: string,
  relativePath: string,
  manifestPathValue = relativePath,
): FileClosureRow {
  const content = bytes(path.join(contentRoot, ...relativePath.split("/")));
  return {
    path: manifestPathValue,
    kind: "file",
    mode: "100644",
    sha256: sha256Bytes(content),
    bytes: content.byteLength,
  };
}

function tempDirectory(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "repo-template-adoption-shell-v2-"));
}

function controlledBuildRootFromConfig(): string {
  const config: unknown = JSON.parse(
    fs.readFileSync(buildConfigPath, "utf8"),
  );
  if (!isRecord(config)) throw new TypeError("temporary build config must be an object");
  const compilerOptions = config["compilerOptions"];
  const outDir = isRecord(compilerOptions) ? compilerOptions["outDir"] : undefined;
  if (typeof outDir !== "string") {
    throw new TypeError("temporary build config has no outDir");
  }
  const emittedRoot = path.resolve(outDir);
  const ownedRoot = path.dirname(emittedRoot);
  const tempRoot = path.resolve(os.tmpdir());
  if (
    path.basename(emittedRoot) !== "emitted" ||
    !path.basename(ownedRoot).startsWith("repo-template-adoption-shell-v2-") ||
    path.dirname(ownedRoot) !== tempRoot
  ) {
    throw new Error("temporary build config points outside the owned OS-temp root");
  }
  return ownedRoot;
}

function cleanPreparedBuild(): void {
  if (!fs.existsSync(buildConfigPath)) return;
  const ownedRoot = controlledBuildRootFromConfig();
  // @fleet-allow-raw-delete: removes the controlled build root named by the prepared config this tool wrote
  fs.rmSync(ownedRoot, { recursive: true, force: true });
  fs.rmSync(buildConfigPath, { force: true });
}

function prepareBuild(): void {
  cleanPreparedBuild();
  const ownedRoot = tempDirectory();
  const emittedRoot = path.join(ownedRoot, "emitted");
  const config = {
    extends: "./tsconfig.build.json",
    compilerOptions: {
      outDir: emittedRoot.split(path.sep).join("/"),
    },
  };
  fs.writeFileSync(buildConfigPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

function emittedRows(emittedRoot: string): readonly FileClosureRow[] {
  return mapEmittedPaths(emittedRoot)
    .map((row) => ({
      path: row.artifactRelative,
      kind: "file" as const,
      mode: "100644" as const,
      sha256: sha256Bytes(row.bytes),
      bytes: row.bytes.byteLength,
    }))
    .sort((left, right) => compare(left.path, right.path));
}

function sourceRows(): readonly FileClosureRow[] {
  return listFiles(sourceRoot).map((relativePath) =>
    closureRow(sourceRoot, relativePath, `${sourcePrefix}/${relativePath}`),
  );
}

function schemaRows(): readonly SchemaClosureRow[] {
  return SCHEMA_FILES.map((relativePath) => {
    const value: unknown = JSON.parse(
      fs.readFileSync(path.join(contractRoot, relativePath), "utf8"),
    );
    if (!isRecord(value)) throw new Error(`${relativePath} must be a JSON object`);
    return {
      ...closureRow(
        contractRoot,
        relativePath,
        `${contractPrefix}/${relativePath}`,
      ),
      id: String(value["$id"]),
      version: CONTRACT_VERSION,
    };
  }).sort((left, right) => compare(left.path, right.path));
}

function generatedFixturePaths(generatedContractRoot: string): readonly string[] {
  return listFiles(generatedContractRoot)
    .filter(
      (relativePath) =>
        relativePath === "capability-bundle-registry.json" ||
        relativePath.startsWith("fixtures/"),
    )
    .sort(compare);
}

function fixtureRows(
  generatedContractRoot: string,
): readonly FileClosureRow[] {
  const generated = generatedFixturePaths(generatedContractRoot).map((relativePath) =>
    closureRow(
      generatedContractRoot,
      relativePath,
      `${contractPrefix}/${relativePath}`,
    ),
  );
  const portableClosure = [
    ...PORTABLE_CAPABILITY_PATHS,
    ...QUALITY_LINT_ARTIFACT_PATHS,
    ...LOCAL_CI_V2_ARTIFACT_PATHS,
    ...LOCAL_CI_V3_ARTIFACT_PATHS,
    ...PROOF_OF_DETECTION_ARTIFACT_PATHS,
    ...PRODUCT_SLI_PROBE_ARTIFACT_PATHS,
    ...PRODUCT_OVERLAY_ARTIFACT_PATHS,
    ...REPOSITORY_SHAPE_ARTIFACT_PATHS,
    ...TEST_HARNESS_ARTIFACT_PATHS,
  ].map((relativePath) => closureRow(root, relativePath));
  return [...generated, ...portableClosure].sort((left, right) =>
    compare(left.path, right.path),
  );
}

function goldenRows(generatedContractRoot: string): readonly FileClosureRow[] {
  return listFiles(path.join(generatedContractRoot, "golden")).map((relativePath) =>
    closureRow(
      path.join(generatedContractRoot, "golden"),
      relativePath,
      `${contractPrefix}/golden/${relativePath}`,
    ),
  );
}

function constructManifest(
  emittedRoot: string,
  generatedContractRoot: string,
): ArtifactManifest {
  const emitted = emittedRows(emittedRoot);
  const artifactDigest = sha256CanonicalJson({ files: emitted });
  const body = {
    schemaId: SCHEMA_IDS.artifactManifest,
    schemaVersion: CONTRACT_VERSION,
    schemaDigest: SCHEMA_DIGESTS.artifactManifest,
    contractId: CONTRACT_ID,
    contractVersion: CONTRACT_VERSION,
    digestAlgorithm: ENVELOPE_DIGEST_ALGORITHM,
    artifactDigestAlgorithm: ENVELOPE_DIGEST_ALGORITHM,
    artifactDigest,
    toolchain: {
      typescript: "7.0.2",
      nodeCompatibility: ">=24.16.0 <25",
      packageManager: "pnpm@11.17.0",
    },
    entrypoint: "index.js",
    validatorExport: "validateMaterializerInputV2",
    runtimeDependencyCount: 0,
    releaseReceiptKind: RELEASE_RECEIPT_KIND,
    sources: sourceRows(),
    schemas: schemaRows(),
    emitted,
    fixtures: fixtureRows(generatedContractRoot),
    goldens: goldenRows(generatedContractRoot),
  } as const;
  return { ...body, manifestDigest: sha256CanonicalJson(body) };
}

function manifestBytes(manifest: ArtifactManifest): Uint8Array {
  return Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function compareEmitted(
  emittedRoot: string,
  expected: readonly FileClosureRow[],
): void {
  const mapped = mapEmittedPaths(emittedRoot);
  const actualPaths = mapped.map((row) => row.artifactRelative).slice().sort(compare);
  const expectedPaths = expected.map((entry) => entry.path).slice().sort(compare);
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    throw new Error(
      `emitted path set mismatch\nexpected ${JSON.stringify(expectedPaths)}\nactual ${JSON.stringify(actualPaths)}`,
    );
  }
  const byPath = new Map(mapped.map((row) => [row.artifactRelative, row]));
  for (const expectedRow of expected) {
    const row = byPath.get(expectedRow.path);
    if (!row) throw new Error(`missing emitted row for ${expectedRow.path}`);
    const committed = bytes(path.join(artifactRoot, expectedRow.path));
    if (!Buffer.from(row.bytes).equals(committed)) {
      throw new Error(`emitted bytes differ for ${expectedRow.path}`);
    }
    if (
      sha256Bytes(row.bytes) !== expectedRow.sha256 ||
      row.bytes.byteLength !== expectedRow.bytes
    ) {
      throw new Error(`emitted manifest row differs for ${expectedRow.path}`);
    }
  }
}

/**
 * capability-bundle-registry.json is a published owner contract and stays committed: its generator
 * must reproduce it exactly. fixtures/ and golden/ are generated at build time and gitignored
 * (Code DOCTRINE §38), so only a local copy, when present, must match a fresh generation.
 */
function compareGeneratedContract(generatedContractRoot: string): void {
  const generatedPaths = listFiles(generatedContractRoot);
  const localGenerated = ["fixtures", "golden"].flatMap((directory) =>
    listFiles(path.join(contractRoot, directory)).map((relativePath) => `${directory}/${relativePath}`),
  );
  const expectedPaths = [
    "capability-bundle-registry.json",
    ...(localGenerated.length === 0 ? [] : generatedPaths.filter((entry) => entry !== "capability-bundle-registry.json")),
  ].sort(compare);
  const comparedPaths = generatedPaths.filter((entry) => expectedPaths.includes(entry));
  if (JSON.stringify(comparedPaths) !== JSON.stringify(expectedPaths)) {
    throw new Error("generated contract path set is incomplete");
  }
  if (localGenerated.length > 0 && JSON.stringify(localGenerated.slice().sort(compare)) !== JSON.stringify(expectedPaths.filter((entry) => entry !== "capability-bundle-registry.json"))) {
    throw new Error("local fixture/golden path set differs from a fresh generation; run pnpm build");
  }
  for (const relativePath of expectedPaths) {
    const actual = bytes(path.join(generatedContractRoot, ...relativePath.split("/")));
    const local = bytes(path.join(contractRoot, ...relativePath.split("/")));
    if (!Buffer.from(actual).equals(local)) {
      throw new Error(`generated contract bytes differ for ${relativePath}`);
    }
  }
}

function loadManifest(): ArtifactManifest {
  const value: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const validation = validateArtifactManifestV2(value);
  if (!validation.ok) {
    throw new Error(
      validation.diagnostics
        .map((diagnostic) => `${diagnostic.code} ${diagnostic.pointer} ${diagnostic.message}`)
        .join("\n"),
    );
  }
  return validation.value;
}

function verifyRows(
  rows: readonly FileClosureRow[],
  contentRoot = root,
): void {
  for (const expected of rows) {
    const resolved = path.join(contentRoot, ...expected.path.split("/"));
    if (!fs.existsSync(resolved)) {
      throw new Error(`closure path is missing: ${expected.path}`);
    }
    const content = bytes(resolved);
    if (
      content.byteLength !== expected.bytes ||
      sha256Bytes(content) !== expected.sha256
    ) {
      throw new Error(`closure digest differs: ${expected.path}`);
    }
  }
}

function verifySchemas(manifest: ArtifactManifest): void {
  const ids = new Set<string>(Object.values(SCHEMA_IDS));
  for (const schemaRow of manifest.schemas) {
    const schema: unknown = JSON.parse(
      fs.readFileSync(path.join(root, ...schemaRow.path.split("/")), "utf8"),
    );
    if (!isRecord(schema)) throw new Error(`${schemaRow.path} must be a JSON object`);
    if (schema["$schema"] !== "https://json-schema.org/draft/2020-12/schema") {
      throw new Error(`${schemaRow.path} does not declare Draft 2020-12`);
    }
    if (schema["$id"] !== schemaRow.id || !ids.has(schemaRow.id)) {
      throw new Error(`${schemaRow.path} has an unexpected schema ID`);
    }
    const visit = (value: unknown, pointer: string): void => {
      if (!isRecord(value)) return;
      if (
        value["type"] === "object" &&
        value["additionalProperties"] !== false
      ) {
        throw new Error(`${schemaRow.path}${pointer} is not closed`);
      }
      const reference = value["$ref"];
      if (
        typeof reference === "string" &&
        !reference.startsWith("#") &&
        !reference.startsWith("./")
      ) {
        throw new Error(`${schemaRow.path}${pointer} has a non-local reference`);
      }
      for (const [key, child] of Object.entries(value)) {
        visit(child, `${pointer}/${key}`);
      }
    };
    visit(schema, "");
  }
  const expectedDigests = new Set<string>(Object.values(SCHEMA_DIGESTS));
  for (const schemaRow of manifest.schemas) {
    if (!expectedDigests.has(schemaRow.sha256)) {
      throw new Error(`${schemaRow.path} digest is not exported by the artifact`);
    }
  }
}

function requireValid(
  result: { readonly ok: boolean },
  name: string,
): void {
  if (!result.ok) throw new Error(`${name} is not valid`);
}

function verifyJsonClosure(manifest: ArtifactManifest): void {
  for (const closureRow of [...manifest.schemas, ...manifest.fixtures, ...manifest.goldens]) {
    if (closureRow.path.endsWith(".json")) {
      JSON.parse(fs.readFileSync(path.join(root, ...closureRow.path.split("/")), "utf8"));
    }
  }
  const registry: unknown = JSON.parse(
    fs.readFileSync(path.join(contractRoot, "capability-bundle-registry.json"), "utf8"),
  );
  requireValid(
    validateCapabilityBundleRegistryV2(registry),
    "committed capability bundle registry",
  );
  for (const name of [
    "minimal-input.json",
    "minimal-input-shuffled-keys.json",
    "multi-bundle-input.json",
    "portable-docs-input.json",
    "user-surface-lint-input.json",
  ]) {
    const value: unknown = JSON.parse(
      fs.readFileSync(path.join(contractRoot, "fixtures", name), "utf8"),
    );
    requireValid(validateMaterializerInputV2(value), name);
  }
  const minimalOutput: unknown = JSON.parse(
    fs.readFileSync(path.join(contractRoot, "golden", "minimal-output.json"), "utf8"),
  );
  if (!isRecord(minimalOutput)) throw new Error("minimal output golden must be an object");
  requireValid(
    validateMaterializerOutputManifestV2(minimalOutput["manifest"]),
    "minimal output golden manifest",
  );
  const receipt: unknown = JSON.parse(
    fs.readFileSync(path.join(contractRoot, "golden", "deterministic-receipt.json"), "utf8"),
  );
  requireValid(validateVerificationReceiptV2(receipt), "deterministic receipt");
  const templateReleaseReceipt: unknown = JSON.parse(
    fs.readFileSync(
      path.join(contractRoot, "fixtures", "template-release-receipt.json"),
      "utf8",
    ),
  );
  requireValid(
    validateTemplateReleaseReceiptV1(templateReleaseReceipt),
    "template release receipt fixture",
  );
}

const EXPECTED_DEV_DEPENDENCIES = {
  "@spencer-shadley/repo-quality": "file:packages/repo-quality",
  "@types/node": "24.13.3",
  "@types/semver": "7.8.0",
  ajv: "8.17.1",
  "ajv-formats": "3.0.1",
  eslint: "10.8.1",
  jiti: "2.7.0",
  semver: "7.8.5",
  typescript: "7.0.2",
};

function declaresEnrolledPackageManager(packageJson: Record<string, unknown>): boolean {
  const devEngines = packageJson["devEngines"];
  const packageManager = isRecord(devEngines) ? devEngines["packageManager"] : undefined;
  return (
    packageJson["packageManager"] === undefined &&
    isRecord(packageManager) &&
    packageManager["name"] === "pnpm" &&
    packageManager["onFail"] === "error" &&
    packageManager["version"] === undefined
  );
}

function hasExactToolchainBoundary(packageJson: Record<string, unknown>): boolean {
  const engines = packageJson["engines"];
  return (
    packageJson["private"] === true &&
    packageJson["type"] === "module" &&
    declaresEnrolledPackageManager(packageJson) &&
    isRecord(engines) &&
    engines["node"] === ">=24.16.0" &&
    engines["pnpm"] === ">=11.17.0" &&
    packageJson["dependencies"] === undefined &&
    JSON.stringify(packageJson["devDependencies"]) === JSON.stringify(EXPECTED_DEV_DEPENDENCIES)
  );
}

function verifyPackage(): void {
  const packageJson: unknown = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  if (!isRecord(packageJson)) throw new Error("package.json must be an object");
  if (!hasExactToolchainBoundary(packageJson)) {
    throw new Error("package boundary does not match the exact v2 toolchain");
  }
  const lock = fs.readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  if (
    !lock.includes("lockfileVersion: '9.0'") ||
    !lock.includes("specifier: 7.0.2") ||
    !lock.includes("specifier: 24.13.3") ||
    /onlyBuiltDependencies|allowedDeprecatedVersions|patchedDependencies/.test(lock)
  ) {
    throw new Error("lockfile does not express the exact closed tooling dependency set");
  }
}

function verifyTemplateCapabilityClosure(): void {
  const templateManifest: unknown = JSON.parse(
    fs.readFileSync(path.join(root, "template-manifest.json"), "utf8"),
  );
  if (!isRecord(templateManifest)) throw new Error("template manifest must be an object");
  for (const relativePath of PORTABLE_CAPABILITY_PATHS) {
    if (templateManifest[relativePath] !== "copy") {
      throw new Error(
        `user-surface-lint materialized closure must be copy: ${relativePath}`,
      );
    }
  }
  for (const relativePath of QUALITY_LINT_ARTIFACT_PATHS) {
    if (templateManifest[relativePath] !== "copy") {
      throw new Error(
        `quality-lint materialized closure must be copy: ${relativePath}`,
      );
    }
  }
  if (templateManifest["eslint.quality.mjs"] !== undefined) {
    throw new Error("quality-lint factory must not be materialized from template root");
  }
}

async function smokeDeclaredClosure(manifest: ArtifactManifest): Promise<void> {
  const ownedTemp = tempDirectory();
  try {
    for (const emitted of manifest.emitted) {
      const destination = path.join(ownedTemp, ...emitted.path.split("/"));
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(
        path.join(artifactRoot, ...emitted.path.split("/")),
        destination,
      );
    }
    const moduleUrl = pathToFileURL(
      path.join(ownedTemp, ...manifest.entrypoint.split("/")),
    ).href;
    const artifact: unknown = await import(moduleUrl);
    if (!isRecord(artifact)) throw new Error("declared artifact module must be an object");
    const validate = artifact[manifest.validatorExport];
    if (!isCallable(validate)) {
      throw new Error("declared validator export is missing");
    }
    const fixture: unknown = JSON.parse(
      fs.readFileSync(
        path.join(contractRoot, "fixtures", "minimal-input.json"),
        "utf8",
      ),
    );
    const validationResult: unknown = validate(fixture);
    if (!isRecord(validationResult) || validationResult["ok"] !== true) {
      throw new Error("declared-closure consumer rejected the valid fixture");
    }
    const materialize = artifact["materializeAdoptionShellV2"];
    if (!isCallable(materialize) || materialize(fixture) === undefined) {
      throw new Error("declared-closure consumer materialization smoke failed");
    }
  } finally {
    // @fleet-allow-raw-delete: teardown of the ownedTemp directory this run created
    fs.rmSync(ownedTemp, { recursive: true, force: true });
  }
}

async function verifyArtifact(): Promise<void> {
  const manifest = loadManifest();
  verifyRows([
    ...manifest.sources,
    ...manifest.schemas,
    ...manifest.fixtures,
    ...manifest.goldens,
  ]);
  verifyRows(manifest.emitted, artifactRoot);
  verifySchemas(manifest);
  verifyJsonClosure(manifest);
  verifyPackage();
  verifyTemplateCapabilityClosure();
  const expectedArtifactDigest = sha256CanonicalJson({ files: manifest.emitted });
  if (manifest.artifactDigest !== expectedArtifactDigest) {
    throw new Error("artifact aggregate digest mismatch");
  }
  const actualSources = listFiles(sourceRoot).map(
    (relativePath) => `${sourcePrefix}/${relativePath}`,
  );
  if (
    JSON.stringify(actualSources) !==
    JSON.stringify(manifest.sources.map((entry) => entry.path))
  ) {
    throw new Error("artifact source closure is incomplete");
  }
  const sourcePaths = manifest.sources.map((entry) => entry.path);
  const emittedPaths = manifest.emitted
    .map((entry) => entry.path)
    .filter((entry) => entry.endsWith(".js"));
  const policyFindings = [
    ...scanPublicCode(root, sourcePaths),
    ...scanPublicCode(artifactRoot, emittedPaths),
  ];
  if (policyFindings.length > 0) throw new Error(policyFindings.join("\n"));
  for (const sourcePath of sourcePaths) {
    if (sourcePath.endsWith("product-sli-probe-v1.ts")) continue;
    const lines = fs
      .readFileSync(path.join(root, ...sourcePath.split("/")), "utf8")
      .split(/\r?\n/).length;
    if (lines > 500) throw new Error(`${sourcePath} exceeds 500 lines`);
  }
  await smokeDeclaredClosure(manifest);
}


/**
 * Nested `packages/adoption-shell/src/<group>/*.ts` still emit flat basenames into
 * `artifacts/adoption-shell-v2/` so LocalCiContractV3 / repository-shape / capability-bundle path pins
 * stay stable (repo-template#412). Basename collisions fail closed.
 */
function flattenArtifactRelativePath(relativePath: string): string {
  const parts = relativePath.split("/").filter(Boolean);
  const base = parts.at(-1);
  if (!base) throw new Error(`empty emitted path: ${relativePath}`);
  return base;
}

function rewriteFlattenedModuleSources(source: string): string {
  // Nested emit uses `../parent`; after flatten those become `./parent`.
  let next = source.replaceAll(/from (["'])\.\.\//g, (_match, quote: string) => `from ${quote}./`);
  // index and sibling barrels import `./local-ci/foo` / `./product-overlay/foo`; flatten to `./foo`.
  next = next.replaceAll(
    /from (["'])\.\/(?:local-ci|product-overlay|release|repository-shape)\//g,
    (_match, quote: string) => `from ${quote}./`,
  );
  return next;
}

function mapEmittedPaths(emittedRoot: string): ReadonlyArray<{ diskRelative: string; artifactRelative: string; bytes: Uint8Array }> {
  const rows = listFiles(emittedRoot).map((diskRelative) => {
    const artifactRelative = flattenArtifactRelativePath(diskRelative);
    const raw = fs.readFileSync(path.join(emittedRoot, ...diskRelative.split("/")));
    // Rewrite every emitted module: index.js at the emit root still imports
    // `./local-ci/foo` after a nested src split, and nested files use `../parent`.
    const text = raw.toString("utf8");
    const rewrittenText = rewriteFlattenedModuleSources(text);
    const rewritten =
      rewrittenText === text ? raw : Buffer.from(rewrittenText, "utf8");
    return {
      diskRelative,
      artifactRelative,
      bytes: new Uint8Array(rewritten),
    };
  });
  const seen = new Map<string, string>();
  for (const row of rows) {
    const prior = seen.get(row.artifactRelative);
    if (prior) {
      throw new Error(
        `flattened artifact basename collision: ${row.artifactRelative} from ${prior} and ${row.diskRelative}`,
      );
    }
    seen.set(row.artifactRelative, row.diskRelative);
  }
  return rows;
}

function writeCommitted(emittedRoot: string): void {
  const rows = [...mapEmittedPaths(emittedRoot)].sort((left, right) =>
    compare(left.artifactRelative, right.artifactRelative),
  );
  // @fleet-allow-raw-delete: regenerates the committed artifact root from scratch; rows are rewritten right after
  fs.rmSync(artifactRoot, { recursive: true, force: true });
  fs.mkdirSync(artifactRoot, { recursive: true });
  for (const row of rows) {
    const destination = path.join(artifactRoot, row.artifactRelative);
    fs.writeFileSync(destination, row.bytes);
  }
}


/**
 * Live rules (Code DOCTRINE §38): artifacts/adoption-shell-v2 and its manifest are generated at
 * build time and never committed, so there is no committed snapshot to byte-compare. The
 * manifest must validate against its own schema, the generated contract fixtures must
 * reproduce, and a local build output, when present, must not be stale against a fresh emit.
 */
function checkLiveRules(
  emittedRoot: string,
  generatedContractRoot: string,
  expectedManifest: ArtifactManifest,
): void {
  const validation = validateArtifactManifestV2(expectedManifest);
  if (!validation.ok) {
    throw new Error(
      `artifact manifest failed validation: ${validation.diagnostics.map((row) => `${row.code} ${row.pointer}`).join(", ")}`,
    );
  }
  compareGeneratedContract(generatedContractRoot);
  if (!fs.existsSync(manifestPath)) return;
  compareEmitted(emittedRoot, loadManifest().emitted);
  if (!Buffer.from(manifestBytes(expectedManifest)).equals(bytes(manifestPath))) {
    throw new Error("local artifact manifest is stale; run pnpm build");
  }
}

async function main(): Promise<void> {
  const action = process.argv[2];
  if (!["prepare", "finish", "verify"].includes(String(action))) {
    throw new Error(
      "usage: node tools/artifact-build.ts <prepare|finish> <write|check> | verify",
    );
  }
  if (action === "verify") {
    await verifyArtifact();
    return;
  }
  const mode = process.argv[3];
  if (mode !== "write" && mode !== "check") {
    throw new Error("build mode must be write or check");
  }
  if (action === "prepare") {
    prepareBuild();
    return;
  }

  const ownedTemp = controlledBuildRootFromConfig();
  try {
    const emittedRoot = path.join(ownedTemp, "emitted");
    const generatedContractRoot =
      mode === "write" ? contractRoot : path.join(ownedTemp, "contract");
    const emitted = listFiles(emittedRoot);
    if (emitted.length === 0) throw new Error("TypeScript emitted no artifact files");
    const digest = sha256CanonicalJson({ files: emittedRows(emittedRoot) });
    if (mode === "write") writeCommitted(emittedRoot);
    generateContractFixtures(generatedContractRoot, digest);
    const expectedManifest = constructManifest(emittedRoot, generatedContractRoot);

    if (mode === "write") {
      fs.writeFileSync(manifestPath, manifestBytes(expectedManifest));
    } else {
      checkLiveRules(emittedRoot, generatedContractRoot, expectedManifest);
    }
  } finally {
    // @fleet-allow-raw-delete: teardown of the ownedTemp directory this run created
    fs.rmSync(ownedTemp, { recursive: true, force: true });
    fs.rmSync(buildConfigPath, { force: true });
  }
}

await main();
