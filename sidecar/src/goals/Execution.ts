// @effect-diagnostics nodeBuiltinImport:off -- Inspect only declared local output paths inside the assignment checkout.
import { lstat, realpath } from "node:fs/promises";
import { relative, resolve, isAbsolute, sep } from "node:path";
import type { GoalPortion, OrchestrationV2TurnItem, TaskRun } from "@orbit/contracts";
import { requiredChecks, runEvidence, type RunEvidence } from "@orbit/shared/runEvidence";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { reviewPassed } from "./GoalPortions.ts";

type RecordOfWork = NonNullable<GoalPortion["execution"]>;
function localFile(root: string, name: string) {
  const path = relative(root, resolve(root, name));
  return !path || path === ".." || path.startsWith(".." + sep) || isAbsolute(path)
    ? null
    : path.normalize("NFC");
}

export function unexpectedChanges(root:string|null,outputs:readonly string[],items:readonly OrchestrationV2TurnItem[]){
  return items.some(item=>item.type==="file_change" && (item.changes?.length?item.changes.map(c=>c.path):[item.fileName]).some(name=>!root||!outputs.includes(localFile(root,name)??"")));
}
export async function fileEvidence(
  root: string | null,
  outputs: readonly string[],
  items: readonly OrchestrationV2TurnItem[],
  previous: readonly string[] = [],
) {
  const paths = new Set(previous);
  for (const item of items) {
    if (item.type !== "file_change" || item.status !== "completed" || !root) continue;
    for (const name of item.changes?.length ? item.changes.map((change) => change.path) : [item.fileName]) {
      const path = localFile(root, name);
      if (path) paths.add(path);
    }
  }
  const missing: string[] = [];
  const checkout = root && outputs.length ? await realpath(root).catch(() => null) : null;
  for (const path of outputs) {
    if (!checkout || !paths.has(path) || localFile(checkout, path) !== path) {
      missing.push(path);
      continue;
    }
    try {
      const file = resolve(checkout, path);
      const actual = await realpath(file);
      if (actual.normalize("NFC") !== file.normalize("NFC") || !(await lstat(file)).isFile())
        missing.push(path);
    } catch {
      missing.push(path);
    }
  }
  return { files: [...new Set([...outputs.filter((f) => paths.has(f)), ...paths])].slice(0, 100), missing };
}

export function workCheck(
  part: GoalPortion,
  items: readonly OrchestrationV2TurnItem[],
  result: string | undefined,
  missing: readonly string[],
  observed?: RunEvidence,
) {
  const check = observed ?? runEvidence(
    "done",
    items.map((item, position) => ({ position, item })),
    { required: requiredChecks(part.instructions, ...(part.criteria ?? [])) },
  );
  if (check?.blocked) return { error: check.detail } as const;
  if (part.reviewRole === "review") {
    if (!reviewPassed(result) || items.some((i) => i.type === "file_change"))
      return {
        error: "Independent review did not pass cleanly. Inspect the reviewer’s evidence before continuing.",
      } as const;
    const evidence = result!.trim().split(/\r?\n/).slice(1).join("\n").trim();
    if (evidence.length < 20 || /^(?:ok|done|all good|all checks passed)[. !]*$/i.test(evidence))
      return {
        error:
          "The reviewer supplied no supporting evidence. Request a specific finding for each deliverable.",
      } as const;
    const checked = new Set(
      evidence.split(/\r?\n/).flatMap((line) => {
        const m = /^\s*#(\d+)(?:\.[CF]\d+)?\b[\s.:–—-]+(.{12,})/.exec(line);
        return m ? [Number(m[1]) - 1] : [];
      }),
    );
    if (!part.dependsOn?.length || part.dependsOn.some((n) => !checked.has(n)))
      return {
        error:
          "Independent review is missing a finding for at least one assignment. Verify each numbered requirement.",
      } as const;
    return { evidence: "reviewed" } as const;
  }
  if (missing.length)
    return {
      error:
        "Missing output evidence for " +
        missing.slice(0, 6).join(", ") +
        ". Check the original checkout before proceeding.",
    } as const;
  if (!result)
    return { error: "The assignment finished without a result. Review its chat before continuing." } as const;
  return { evidence: check?.label === "Verified" ? "checked" : "reported" } as const;
}

export const usageFor = Effect.fn("goal.usage")(function* (run: TaskRun, strict=false) {
  const db = yield* SqlClient.SqlClient;
  const ids = run.history?.runtimeIds ?? [];
  if (!ids.length) return undefined;
  if(strict){
    const [coverage]=yield* db<{runs:number;missing:number}>`SELECT count(DISTINCT a.run_id) runs,
      sum(CASE WHEN json_extract(t.payload_json,'$.turnTokenUsage.usageStatus')='complete'
        AND json_extract(t.payload_json,'$.turnTokenUsage.usageScope')='main_agent'
        AND json_extract(t.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
        AND json_extract(t.payload_json,'$.turnTokenUsage.inputTokens') IS NOT NULL
        AND json_extract(t.payload_json,'$.turnTokenUsage.outputTokens') IS NOT NULL
        AND (json_extract(t.payload_json,'$.turnTokenUsage.hasSubagents') IS NOT 1 OR json_extract(t.payload_json,'$.turnTokenUsage.otherUsage') IS NOT NULL) THEN 0 ELSE 1 END) missing
      FROM orchestration_v2_projection_run_attempts a LEFT JOIN orchestration_v2_projection_provider_turns t
      ON a.attempt_id=t.run_attempt_id AND a.thread_id=t.thread_id
      WHERE a.thread_id=${run.threadId} AND ${db.in("a.run_id",ids)}`;
    if(coverage?.runs!==ids.length||coverage.missing)return undefined;
  }
  const [row] = yield* db<{ tokens: number | null }>`
    SELECT sum(json_extract(t.payload_json,'$.turnTokenUsage.inputTokens')+
      json_extract(t.payload_json,'$.turnTokenUsage.outputTokens')+
      coalesce(json_extract(t.payload_json,'$.turnTokenUsage.otherUsage.inputTokens'),0)+
      coalesce(json_extract(t.payload_json,'$.turnTokenUsage.otherUsage.outputTokens'),0)) AS tokens
    FROM orchestration_v2_projection_run_attempts a JOIN orchestration_v2_projection_provider_turns t
      ON a.attempt_id=t.run_attempt_id AND a.thread_id=t.thread_id
    WHERE a.thread_id=${run.threadId} AND ${db.in("a.run_id", ids)}
      AND json_extract(t.payload_json,'$.turnTokenUsage.usageStatus')='complete'
      AND json_extract(t.payload_json,'$.turnTokenUsage.usageScope')='main_agent'
      AND json_extract(t.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1`;
  return row?.tokens ?? undefined;
});

export function snapshot(part: GoalPortion, run: TaskRun, extra: RecordOfWork = {}): RecordOfWork {
  return {
    ...part.execution,
    started: part.execution?.started ?? run.startedAt,
    finished: run.history?.completedAt ?? undefined,
    resumed: !!(part.execution?.resumed || run.recovered || (run.history?.runtimeIds.length ?? 0) > 1),
    ...extra,
  };
}

export function mayCorrect(
  part: GoalPortion,
  run: TaskRun,
  items: readonly OrchestrationV2TurnItem[],
  missing: readonly string[],
) {
  if (
    !part.execution ||
    part.execution.correction ||
    part.reviewRole === "after-review" ||
    (part.reviewRole !== "review" && (!part.outputs?.length || !missing.length)) ||
    run.recovered ||
    run.revisesRunId ||
    !run.history?.checkout ||
    run.history.runtimeIds.length !== 1 ||
    run.history.status !== "completed" ||
    !run.history.runtimeId
  )
    return false;
  return (
    items.length > 0 &&
    items.some((i) => i.type === "assistant_message") &&
    items.every(
      (item) =>
        [
          "user_message",
          "assistant_message",
          "reasoning",
          "checkpoint",
          "system_notice",
          "notification",
        ].includes(item.type) ||
        (part.reviewRole !== "review" && item.type === "file_change" && item.status === "completed") ||
        (item.type === "command_execution" &&
          String(item.id).includes("native-item:workspace-preparation%3A") &&
          item.input === "Preparing workspace" &&
          item.status === "completed" &&
          item.title === "Workspace ready"),
    )
  );
}
