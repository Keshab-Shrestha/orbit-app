import type {
  Goal,
  GoalPortion,
  OrchestrationV2ThreadShell,
  ProjectId,
  TaskRun,
} from "@orbit/contracts";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as SqlClient from "effect/sql/SqlClient";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import { rankSpecialists, routingProfiles } from "../agents/SpecialistRouting.ts";
import { claimedByBatch, intersects } from "./OutputClaims.ts";
import { category, previousAutomaticAgent } from "../agents/AgentEvaluation.ts";
import { TaskRunService } from "../taskRuns/TaskRunService.ts";
import { requirements } from "./Preflight.ts";
import { adaptTeam } from "./ProjectLearning.ts";
import { GoalService } from "./GoalService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

export function collides(a: GoalPortion, b: GoalPortion) {
  if (a.assignmentId === b.assignmentId || !b.outputs?.length) return false;
  return intersects(a.outputs ?? [], b.outputs);
}

export const outputConflict = Effect.fn("goal.outputs")(function* (
  goal: Goal,
  part: GoalPortion,
  project: ProjectId,
) {
  const db = yield* SqlClient.SqlClient;
  if (
    part.outputs?.length &&
    (yield* claimedByBatch(db, project, part.execution?.workspace, part.outputs))
  )
    return true;
  const others = yield* (yield* GoalService).scheduled();
  for (const row of others) {
    if (
      !row.portions.some(
        (p) =>
          collides(part, p) &&
          (p.dispatchState === "running" ||
            (p.dispatchState === "needs_attention" && !p.execution?.paused)),
      )
    )
      continue;
    if (row.goalTaskId === goal.goalTaskId) return true;
    if (
      part.execution?.workspace &&
      row.portions.some(
        (p) =>
          p.execution?.workspace === part.execution?.workspace &&
          collides(part, p) &&
          (p.dispatchState === "running" ||
            (p.dispatchState === "needs_attention" && !p.execution?.paused)),
      )
    )
      return true;
    const manager = yield* (yield* ThreadManagementService).getThreadShell(row.managerThreadId);
    if (manager?.projectId === project && !manager.deletedAt && !manager.archivedAt) return true;
  }
  return false;
});

export const rebalance = Effect.fn("goal.rebalance")(function* (
  goal: Goal,
  part: GoalPortion,
  manager: OrchestrationV2ThreadShell,
  failed?: TaskRun,
) {
  const plan=goal.portions[0]?.supervision;
  if(plan && (!plan.limits.rebalance || plan.stage!=="expanded" || plan.paused))return false;
  if (
    !part.assignmentId ||
    !part.execution ||
    !part.automaticAgent ||
    part.previousAssignments?.length ||
    part.reviewRole || part.consultation || goal.portions.some(p=>p.correctionOwner!==undefined && goal.portions[p.correctionOwner]?.assignmentId===part.assignmentId) ||
    part.execution.correction ||
    part.execution.paused ||
    (part.startedTaskId && !failed)
  )
    return false;
  const service = yield* TaskRunService;
  const active = yield* service.activeAgentIds();
  const brief = part.title + "\n" + part.instructions;
  const outcomes = yield* service.evaluation?.(manager.projectId) ?? Effect.succeed([]);
  const kind = category(brief);
  const recent = outcomes
    .filter((r) => r.agent === part.agentId && r.category === kind && r.outcome !== "provider")
    .slice(0, 3);
  const waiting = goal.portions.filter(
    (p) =>
      p !== part &&
      p.assignmentId !== part.assignmentId &&
      p.approved &&
      !p.execution?.paused &&
      (p.dispatchState === "queued" || p.dispatchState === "running") &&
      (p.sourceAgentId ?? p.agentId) === part.agentId &&
      (p.dependsOn ?? []).every((d) => goal.portions[d]?.dispatchState === "completed"),
  );
  const overloaded =
    waiting.length >= 2 && goal.portions.indexOf(part) > goal.portions.indexOf(waiting[0]!);
  const repeated = recent.filter((r) => r.outcome === "failed").length >= 2;
  const now = yield* Clock.currentTimeMillis;
  const stalled =
    !failed &&
    waiting.some(
      (p) =>
        p.dispatchState === "running" &&
        p.execution?.started &&
        !p.dispatchError &&
        now -
          Math.max(
            Date.parse(p.execution.started),
            Date.parse(p.execution.lastActivity ?? "") || 0,
          ) >
          300000,
    );
  if (failed) {
    if (
      !repeated ||
      failed.history?.status !== "failed" ||
      failed.history.runtimeIds.length !== 1 ||
      !failed.history.runtimeId ||
      failed.revisesRunId ||
      failed.agentId !== part.agentId ||
      failed.taskId !== part.startedTaskId ||
      failed.projectId !== manager.projectId ||
      failed.recovered
    )
      return false;
    const db = yield* SqlClient.SqlClient;
    const unsafe = yield* db`SELECT 1 FROM orchestration_v2_projection_turn_items
      WHERE thread_id=${failed.threadId} AND type NOT IN
      ('user_message','assistant_message','reasoning','error','system_notice','notification','checkpoint') LIMIT 1`;
    if (unsafe.length) return false;
    const shell = yield* (yield* ThreadManagementService).getThreadShell(failed.threadId);
    if (
      !shell ||
      shell.latestRunId !== failed.history.runtimeId ||
      shell.activeRunId ||
      shell.status !== "failed" ||
      shell.archivedAt ||
      shell.deletedAt
    )
      return false;
  } else if (
    (!active.includes(part.agentId) && !repeated && !overloaded && !stalled) ||
    previousAutomaticAgent(part.assignmentId)
  )
    return false;
  const profiles = yield* Effect.promise(routingProfiles);
  const original = profiles.find((p) => p.id === part.agentId);
  if (!original) return false;
  const excluded = new Set([goal.managerAgentId, part.agentId, ...active]);
  for (const p of goal.portions)
    if (p.reviewRole || p.dispatchState === "running") {
      excluded.add(p.agentId);
      if (p.sourceAgentId) excluded.add(p.sourceAgentId);
    }
  const requested = requirements(part.instructions);
  const ranked = rankSpecialists(
    profiles.filter(
      (p) =>
        (!plan||plan.agents.some(a=>a.id===p.id)) &&
        !excluded.has(p.id) &&
        !p.busy &&
        p.model === original.model &&
        requested.skills.every((id) => p.skillIds.includes(id)),
    ),
    brief,
    outcomes,
    manager.modelSelection.model,
  );
  const lessons = yield* (yield* GoalService).lessons?.(manager.projectId) ?? Effect.succeed([]);
  const best = adaptTeam(
    ranked,
    lessons,
    brief,
    goal.portions.map((p) => p.agentId),
    false,
    manager.modelSelection.model,
  )[0];
  if (!best) return false;
  const reason = repeated
    ? "Repeated failures on similar work"
    : stalled
      ? "Independent work moved after five quiet minutes"
      : overloaded
        ? "Balanced independent work across available specialists"
        : "Original specialist busy";
  const next: GoalPortion = {
    agentId: best.id,
    agentName: best.name,
    assignmentId: yield* randomUuidV4,
    title: part.title,
    instructions: part.instructions,
    criteria: part.criteria,
    outputs: part.outputs,
    execution: {
      audit: true,
      lesson: part.execution.lesson,
      workspace: part.execution.workspace,
      baseline: part.execution.baseline,
      acceptedChanges: part.execution.acceptedChanges,
      ...(plan && failed ? {tokens:part.execution.tokens,tokenGap:part.execution.tokens==null||part.execution.tokenGap}:{}),
    },
    startedTaskId: null,
    approved: true,
    automaticAgent: true,
    dependsOn: part.dependsOn,
    dispatchState: "queued",
    routingReason: reason + " · " + best.reason,
    previousAssignments: [
      {
        assignmentId: part.assignmentId,
        agentId: part.agentId,
        agentName: part.agentName,
        startedTaskId: part.startedTaskId,
        reason,
      },
    ],
  };
  return yield* (yield* GoalService).updateAssignment(goal.goalTaskId, next, part.assignmentId);
});
