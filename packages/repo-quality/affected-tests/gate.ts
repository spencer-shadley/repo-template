/**
 * What `fleet-test-affected --gate` tells the land gate (spencer-shadley/code#17397), so a test that already fails at
 * the base commit is not blamed on the change. cli-wrappers owns both formats: it reads each file's test report up to
 * the file's stage line, and hands the selection line's payload to the rerun at the base commit.
 */
import { readFileSync } from "node:fs";
import { normalizeRepoPath } from "./select.ts";

const SCHEMA = "fleet-test-affected.failed-files.v1";

export interface StageDetail {
  /** Machine-readable cause when `finished` is false (`"timeout"` matches cli-wrappers' TIMEOUT_REASON). */
  readonly reason?: string;
  readonly durationMs?: number;
  readonly budgetSeconds?: number;
}

/** `finished`: the file ran to an exit code, so a failure is its tests' verdict rather than a kill or a spawn error. */
export function stageLine(file: string, passed: boolean, finished: boolean, detail: StageDetail = {}): string {
  const verdict = passed ? "pass" : finished ? "fail" : "could-not-execute";
  const payload: Record<string, unknown> = { stageId: `affected:${file}`, verdict, artifacts: [file] };
  if (verdict === "could-not-execute") {
    if (detail.reason) payload["reason"] = detail.reason;
    if (detail.durationMs !== undefined) payload["durationMs"] = detail.durationMs;
    if (detail.budgetSeconds !== undefined) payload["budgetSeconds"] = detail.budgetSeconds;
  }
  return `@@AO_LAND_GATE_STAGE@@${JSON.stringify(payload)}\n`;
}

export function selectionLine(failed: readonly string[]): string {
  return `## gate-selection: ${JSON.stringify({ schema: SCHEMA, files: failed })}\n`;
}

/** The files that failed at the tip, when this run is the gate's rerun at the base commit; null otherwise. */
export function baseRerunFiles(env: NodeJS.ProcessEnv): string[] | null {
  const pin = env["CLI_WRAPPERS_GATE_BASE_SELECTION_FILE"];
  if (!pin) return null;
  const payload: unknown = JSON.parse(readFileSync(pin, "utf8"));
  const { schema, files } = typeof payload === "object" && payload !== null ? Object.fromEntries(Object.entries(payload)) : {};
  if (schema !== SCHEMA || !Array.isArray(files)) throw new Error(`${pin} is not a ${SCHEMA} selection`);
  return files.map((file) => normalizeRepoPath(String(file)));
}
