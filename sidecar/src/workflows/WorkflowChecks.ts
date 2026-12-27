import { RunId, type OrchestrationV2TurnItem } from "@orbit/contracts";
import { runEvidence, type RunEvidence } from "@orbit/shared/runEvidence";
import { requirementsForStep } from "@orbit/shared/workflowPlan";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { fileEvidence } from "../goals/Execution.ts";
import { fingerprints, recorded } from "../goals/ProjectAudit.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";

export const proofInstruction =
  "Report the result first. End with a separate line beginning Checked: followed by specific findings for the Orbit check and any declared files. If you cannot verify the result, end with Blocked: and the reason instead. Never repeat an external action to verify it.";

export function verifyReport(
  text: string,
  items: readonly OrchestrationV2TurnItem[],
  observed?: RunEvidence,
) {
  if (observed?.blocked) return observed.detail;
  const final = text.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
  if (
    !/^Checked:\s+.{12,}$/i.test(final) ||
    /^Checked:\s+(failed|incomplete|blocked)\b/i.test(final) ||
    /\b(unverified|not verified|unable to|cannot verify|not checked|(?:test|tests|build|check|checks|verification|validation|output|command) failed|failed to (?:verify|check|write|create|validate)|could not)\b/i.test(
      final,
    )
  )
    return "Missing or inconclusive verification. Check the step’s final answer.";
  const check =
    observed ??
    runEvidence(
      "done",
      items.map((item, position) => ({ item, position })),
    );
  return check?.blocked ? check.detail : null;
}

export const workflowRuns = Effect.fn("workflow.runs")(function* (
  db: SqlClient.SqlClient,
  taskRunId: string,
  thread: string,
  latest: string,
) {
  const chain = yield* db<{ id: string }>`WITH RECURSIVE chain(id,ordinal) AS (
    SELECT r.run_id,r.ordinal FROM orchestration_v2_projection_runs r JOIN task_runs t ON t.thread_id=r.thread_id
    WHERE t.id=${taskRunId} AND t.thread_id=${thread} AND json_extract(r.payload_json,'$.userMessageId')=t.initial_message_id
    UNION SELECT r.run_id,r.ordinal FROM chain c JOIN orchestration_v2_projection_runs r ON r.thread_id=${thread}
    AND r.ordinal>c.ordinal AND (json_extract(r.payload_json,'$.restartContinuationOfRunId')=c.id
    OR json_extract(r.payload_json,'$.usageLimitContinuationOfRunId')=c.id)
  ) SELECT id FROM chain ORDER BY ordinal`;
  return chain.at(-1)?.id === latest ? chain.map((row) => RunId.make(row.id)) : [];
});

type Proof = {
  workspace: string;
  baseline: string;
  finished: string | null;
  runtime: string | null;
};
export const verifyFiles = Effect.fn("workflow.verifyFiles")(function* (
  db: SqlClient.SqlClient,
  task: string,
  checkout: string,
  prompt: string,
  result?: { runtime: string; items: readonly OrchestrationV2TurnItem[] },
) {
  const { files, invalid } = requirementsForStep(prompt);
  if (invalid)
    return "Review declared outputs. Use up to 32 unique relative paths inside the checkout.";
  if (!files.length) return null;
  const workspace = yield* Effect.promise(() => workspaceStamp(checkout));
  if (!workspace) return "The original workspace is unavailable.";
  yield* db`CREATE TABLE IF NOT EXISTS mac_workflow_proofs (
    task TEXT PRIMARY KEY, workspace TEXT NOT NULL, baseline TEXT NOT NULL,
    finished TEXT, runtime TEXT, created INTEGER DEFAULT (unixepoch()))`;
  const current = yield* Effect.promise(() => fingerprints(checkout, files));
  if (current.includes("unknown")) return "A declared output is unsafe, too large or inaccessible.";
  const encoded = current.join(",");
  if (!result) {
    yield* db`INSERT OR IGNORE INTO mac_workflow_proofs(task,workspace,baseline) VALUES(${task},${workspace},${encoded})`;
    yield* db`DELETE FROM mac_workflow_proofs WHERE created<unixepoch()-7776000 AND finished IS NOT NULL`;
  }
  const [proof] = yield* db<Proof>`SELECT * FROM mac_workflow_proofs WHERE task=${task}`;
  if (!proof || proof.workspace !== workspace) return "Original file checkpoint is unavailable.";
  if (!result)
    return proof.baseline !== encoded || proof.finished
      ? "Files changed while queued. Inspect the workspace before retrying."
      : null;
  if (proof.finished)
    return proof.finished === encoded && proof.runtime === result.runtime
      ? null
      : "Previously checked work changed. Review saved outputs before continuing.";
  const before = proof.baseline.split(",");
  const { missing } = yield* Effect.promise(() => fileEvidence(checkout, files, result.items));
  const bad = files.filter(
    (name, i) => missing.includes(name) || !recorded(current[i]) || before[i] === current[i],
  );
  if (bad.length) return "Missing, unchanged or unconfirmed output · " + bad.slice(0, 4).join(", ");
  const [saved] =
    yield* db`UPDATE mac_workflow_proofs SET finished=${encoded},runtime=${result.runtime}
    WHERE task=${task} AND finished IS NULL AND workspace=${workspace} AND baseline=${proof.baseline} RETURNING task`;
  if (saved) return null;
  const [same] = yield* db`SELECT 1 FROM mac_workflow_proofs
    WHERE task=${task} AND workspace=${workspace} AND finished=${encoded} AND runtime=${result.runtime}`;
  return same
    ? null
    : "The saved checkpoint changed during verification. Review the original output.";
});
