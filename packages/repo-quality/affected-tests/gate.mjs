// @generated from affected-tests/gate.ts. DO NOT EDIT.
// @stack-waiver id=repo-quality-generated-js reason="Published npm entrypoint is generated JavaScript consumed directly by Node."
/**
 * What `fleet-test-affected --gate` tells the land gate (spencer-shadley/code#17397), so a test that already fails at
 * the base commit is not blamed on the change. cli-wrappers owns both formats: it reads each file's test report up to
 * the file's stage line, and hands the selection line's payload to the rerun at the base commit.
 */
import { readFileSync } from "node:fs";
import { normalizeRepoPath } from "./select.mjs";
const SCHEMA = "fleet-test-affected.failed-files.v1";
/** `finished`: the file ran to an exit code, so a failure is its tests' verdict rather than a kill or a spawn error. */
export function stageLine(file, passed, finished, detail = {}) {
    const verdict = passed ? "pass" : finished ? "fail" : "could-not-execute";
    const payload = { stageId: `affected:${file}`, verdict, artifacts: [file] };
    if (verdict === "could-not-execute") {
        if (detail.reason)
            payload["reason"] = detail.reason;
        if (detail.durationMs !== undefined)
            payload["durationMs"] = detail.durationMs;
        if (detail.budgetSeconds !== undefined)
            payload["budgetSeconds"] = detail.budgetSeconds;
    }
    return `@@AO_LAND_GATE_STAGE@@${JSON.stringify(payload)}\n`;
}
export function selectionLine(failed) {
    return `## gate-selection: ${JSON.stringify({ schema: SCHEMA, files: failed })}\n`;
}
/** The files that failed at the tip, when this run is the gate's rerun at the base commit; null otherwise. */
export function baseRerunFiles(env) {
    const pin = env["CLI_WRAPPERS_GATE_BASE_SELECTION_FILE"];
    if (!pin)
        return null;
    const payload = JSON.parse(readFileSync(pin, "utf8"));
    const { schema, files } = typeof payload === "object" && payload !== null ? Object.fromEntries(Object.entries(payload)) : {};
    if (schema !== SCHEMA || !Array.isArray(files))
        throw new Error(`${pin} is not a ${SCHEMA} selection`);
    return files.map((file) => normalizeRepoPath(String(file)));
}
