import type { Goal, ServerProvider } from "@orbit/contracts";
import type { AgentOutcome } from "@orbit/shared/agentPerformance";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { category } from "../agents/AgentEvaluation.ts";
import { readRouting, chooseModel } from "../agents/TaskRouting.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import type { OrchestrationV2ThreadShell } from "@orbit/contracts";

type Metric = {
  id: string;
  instance: string;
  model: string;
  requested: string;
  first: string | null;
  last: string | null;
  output: string | null;
  ended: string | null;
  input: number | null;
  cached: number | null;
  attempts: number;
};
type Event = {
  id: string;
  type: string;
  status: string;
  start: string | number | null;
  end: string;
  repeated: number;
};
const span = (ms: number) =>
  ms < 60000 ? Math.ceil(ms / 1000) + "s" : Math.round(ms / 60000) + "m";
const stamp = (s: string | number | null) => (typeof s === "number" ? s : Date.parse(s ?? ""));
function union(entries: Event[], now: number) {
  let total = 0,
    end = 0;
  for (const item of entries.sort((a, b) => stamp(a.start) - stamp(b.start))) {
    const begin = stamp(item.start),
      finish = ["pending", "running", "in_progress", "waiting"].includes(item.status)
        ? now
        : stamp(item.end);
    if (!Number.isFinite(begin) || !Number.isFinite(finish) || finish < begin || finish > now)
      continue;
    total += Math.max(0, finish - Math.max(end, begin));
    end = Math.max(end, finish);
  }
  return total;
}
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
export const executionTiming = Effect.fn("goal.executionTiming")(function* (
  db: SqlClient.SqlClient,
  goal: Goal,
  manager: OrchestrationV2ThreadShell,
  threads: ThreadManagementService["Service"],
  providers: readonly ServerProvider[],
  history: readonly AgentOutcome[],
  now: number,
) {
  const ids = goal.portions.flatMap((p) => (p.lastRunId ? [p.lastRunId] : []));
  if (!ids.length) return [];
  const project = manager.projectId;
  const runs =
    yield* db<Metric>`SELECT r.run_id id,r.provider_instance_id instance,json_extract(r.payload_json,'$.modelSelection.model') model,
    r.requested_at requested,r.completed_at ended,min(pt.started_at) AS first,count(DISTINCT a.attempt_id) attempts,
    (SELECT max(updated_at) FROM orchestration_v2_projection_turn_items i WHERE i.run_id=r.run_id) AS last,
    (SELECT min(json_extract(payload_json,'$.createdAt')) FROM orchestration_v2_projection_turn_items i WHERE i.run_id=r.run_id AND i.type IN ('assistant_message','reasoning','command_execution','tool_call')) AS output,
    sum(CASE WHEN json_extract(pt.payload_json,'$.turnTokenUsage.usageStatus')='complete' THEN json_extract(pt.payload_json,'$.turnTokenUsage.inputTokens') END) input,
    sum(CASE WHEN json_extract(pt.payload_json,'$.turnTokenUsage.usageStatus')='complete' THEN json_extract(pt.payload_json,'$.turnTokenUsage.cachedInputTokens') END) cached
    FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON r.thread_id=t.thread_id
    LEFT JOIN orchestration_v2_projection_run_attempts a ON r.run_id=a.run_id AND r.thread_id=a.thread_id
    LEFT JOIN orchestration_v2_projection_provider_turns pt ON a.attempt_id=pt.run_attempt_id AND pt.thread_id=r.thread_id
    WHERE ${db.in("r.run_id", ids)} AND t.project_id=${project} AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND json_extract(t.payload_json,'$.guestShare') IS NULL GROUP BY r.run_id`;
  const events =
    yield* db<Event>`SELECT run_id id,type,status,json_extract(payload_json,'$.createdAt') start,updated_at AS end,
    CASE WHEN type='command_execution' AND status='failed' AND length(json_extract(payload_json,'$.input'))>0
    THEN count(*) OVER (PARTITION BY run_id,type,status,json_extract(payload_json,'$.input')) ELSE 0 END repeated
    FROM orchestration_v2_projection_turn_items WHERE ${db.in("run_id", ids)}
    AND type IN ('command_execution','tool_call','file_search','web_search','approval_request','user_input_request','file_change')
    ORDER BY updated_at DESC LIMIT 2000`;
  const notes: string[] = [];
  const settings = yield* readRouting(db).pipe(Effect.orElseSucceed(() => null));
  let suggested = false;
  for (const [index, p] of goal.portions.entries()) {
    const run = runs.find((r) => r.id === p.lastRunId);
    if (!run) continue;
    const until = run.ended ? stamp(run.ended) : now;
    const elapsed = until - stamp(run.requested);
    if (!Number.isFinite(elapsed) || elapsed < 0) continue;
    const items = events.filter((e) => e.id === run.id);
    const owner = (e: Event) => e.type === "approval_request" || e.type === "user_input_request";
    const approvals = union(items.filter(owner), until),
      tools = union(
        items.filter((e) => !owner(e)),
        until,
      );
    const first = stamp(run.first) - stamp(run.requested);
    const response = stamp(run.output) - stamp(run.requested);
    const quiet = now - Math.max(stamp(run.last) || 0, stamp(run.first) || 0, stamp(run.requested));
    const repeated = Math.max(0, ...items.map((e) => e.repeated));
    const waiting = items.some(
      (e) => owner(e) && ["pending", "running", "waiting", "in_progress"].includes(e.status),
    );
    const brief = p.title + " " + p.instructions,
      kind = category(brief);
    const similar = history.filter(
      (h) => h.category === kind && h.outcome === "completed" && h.durationMs !== null,
    );
    const times = (instance: string, model: string) =>
      similar
        .filter((h) => h.instance === instance && h.requested === model)
        .slice(0, 20)
        .map((h) => h.durationMs!);
    const own = times(run.instance, run.model);
    const slow = own.length >= 4 && elapsed > Math.max(60000, median(own) * 1.5);
    const parts = [
      "#" + (index + 1) + " · " + p.agentName,
      run.instance,
      run.model,
      span(elapsed) + " elapsed",
      first >= 0 && "first provider turn " + span(first),
      response >= 0 && "first output " + span(response),
      tools > 0 && "tool activity " + span(tools),
      approvals > 0 && "approval or input " + span(approvals),
      waiting && "waiting for input",
      run.attempts > 1 && run.attempts + " attempts",
      repeated >= 2 && "same command failed " + repeated + " times",
      run.input &&
        run.input.toLocaleString() +
          " recorded input tokens" +
          (run.cached !== null
            ? " (" + Math.round((100 * run.cached) / run.input) + "% cached)"
            : ""),
      !run.ended && quiet >= 120000 && !waiting && "no recorded activity for " + span(quiet),
      slow &&
        "above normal · median " + span(median(own)) + " across " + own.length + " similar tasks",
    ];
    notes.push(parts.filter(Boolean).join(" · "));
    if (
      suggested ||
      !slow ||
      run.ended ||
      waiting ||
      tools + approvals > elapsed / 2 ||
      !settings?.policy.models.length ||
      !run.instance ||
      !run.model
    )
      continue;
    const instance = providers.find((a) => a.instanceId === run.instance);
    if (!instance) continue;
    const options = settings.policy.models.filter((m) => {
      const sample = times(m.instanceId, m.model);
      const all = history
        .filter(
          (h) => h.category === kind && h.instance === m.instanceId && h.requested === m.model,
        )
        .slice(0, 20);
      return (
        sample.length >= 4 &&
        median(sample) < median(own) * 0.8 &&
        all.filter((h) => h.accepted && h.verified).length >= all.length * 0.75
      );
    });
    if (!options.length) continue;
    const choice = yield* chooseModel(
      db,
      { ...settings.policy, models: options },
      {
        project,
        brief,
        base: { instanceId: instance.instanceId, model: run.model },
        runtime: manager.runtimeMode,
        providers,
        allowed: (instanceId) =>
          threads.isProviderInstanceEnabledForProject({ projectId: project, instanceId }),
      },
    );
    if (choice.changed) {
      const faster = times(choice.selection.instanceId, choice.selection.model);
      notes.push(
        "For the next similar assignment consider " +
          choice.selection.instanceId +
          " · " +
          choice.selection.model +
          " · median " +
          span(median(faster)) +
          " over " +
          faster.length +
          " completions. Keep the current run intact.",
      );
      suggested = true;
    }
  }
  if (notes.length)
    notes.unshift(
      "Latest runs · provider startup includes local scheduling. Tool and approval intervals can overlap.",
    );
  return notes;
});
