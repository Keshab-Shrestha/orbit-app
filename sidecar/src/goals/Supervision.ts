import {
  ProviderInstanceId,
  TrimmedNonEmptyString,
  type Goal,
  type GoalPortion,
  type OrchestrationV2ThreadShell,
  type ProjectLimits,
  type ProjectSupervision,
} from "@orbit/contracts";
import { supervisionHold } from "@orbit/shared/goalProgress";
import { needsWorkflowApproval } from "@orbit/shared/workflowPlan";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { memberKey, roster } from "../workflows/OperationStore.ts";
import { providerCheck } from "./Planning.ts";
import { workspaceStamp } from "./WorkspaceContinuity.ts";

const ids = (s: string): string[] => JSON.parse(s);
export function approvalTeam(parts: readonly GoalPortion[]) {
  const members = roster();
  return [...new Set(parts.map((p) => p.agentId))].map((id) => {
    const agent = members.find((m) => m.id === id);
    if (
      !agent ||
      agent.browser ||
      agent.folders !== "[]" ||
      agent.maxRuns < 1 ||
      agent.status === "paused" ||
      agent.status === "failed"
    )
      throw new Error(
        "Choose available specialists without browser access or extra folder grants.",
      );
    return { id, key: memberKey(agent), skills: ids(agent.skills) };
  });
}
export function structureIssue(parts: readonly GoalPortion[]) {
  const pilot = parts[0];
  if (
    !pilot ||
    parts.length < 2 ||
    pilot.outputs?.length ||
    pilot.reviewRole ||
    pilot.dependsOn?.length
  )
    return "Begin with a separate read-only pilot with no file outputs or prerequisites.";
  if (parts.some((p) => !p.instructions.trim() || !p.criteria?.length))
    return "Include instructions and acceptance criteria for every assignment.";
  if (
    parts.some(
      (p) =>
        p.reviewRole === "after-review" || needsWorkflowApproval(p.title + "\n" + p.instructions),
    )
  )
    return "Leave external and destructive actions for a separate owner decision. Propose local work only.";
  if (
    parts.some(
      (p, i) =>
        p.reviewRole !== "review" &&
        !parts.some((q) => q.reviewRole === "review" && q.dependsOn?.includes(i)),
    )
  )
    return "Include an independent read-only review covering every work assignment, including the pilot.";
  return "";
}
export function limitsIssue(l: ProjectLimits, now: number) {
  if (!Number.isSafeInteger(l.deadline) || l.deadline <= now || l.deadline > now + 366 * 86400000)
    return "Set a future deadline within one year.";
  if (
    !Number.isInteger(l.parallel) ||
    l.parallel < 1 ||
    l.parallel > 4 ||
    !Number.isSafeInteger(l.tokens) ||
    l.tokens < 0 ||
    l.tokens > 1e12 ||
    [l.dollars, l.perMillion].some((n) => !Number.isFinite(n) || n < 0 || n > 1e7) ||
    (l.dollars && !l.perMillion)
  )
    return "Check concurrency, token limits and the cost rate.";
  if (
    !l.models.length ||
    l.models.length > 2 ||
    l.models.some((m) => m.model.length > 300 || m.instanceId.length > 160)
  )
    return "Choose an enabled assignment model.";
  return "";
}
export function decision(plan: ProjectSupervision, at: number, text: string): ProjectSupervision {
  return { ...plan, events: [...plan.events.slice(-99), { at, text }] };
}
export function supervisionReady(goal: Goal, part: GoalPortion, now: number) {
  const policy = goal.portions[0]?.supervision;
  if (!policy) return true;
  if (supervisionHold(goal, now)) return false;
  if (policy.stage === "pilot" && goal.portions[0]?.assignmentId !== part.assignmentId)
    return false;
  if (part.outputs?.length && (policy.stage !== "expanded" || !policy.limits.write)) return false;
  return (
    goal.portions.filter(
      (p) => p.dispatchState === "running" && p.assignmentId !== part.assignmentId,
    ).length < policy.limits.parallel
  );
}
export const assignmentAccess = Effect.fn("project.assignmentAccess")(function* (
  plan: ProjectSupervision,
  part: GoalPortion,
  manager: OrchestrationV2ThreadShell,
  root: string,
  now: number,
) {
  if (
    manager.projectId !== plan.project ||
    root !== plan.root ||
    plan.stamp !== (yield* Effect.promise(() => workspaceStamp(root)))
  )
    return { issue: "The approved project folder changed. Review a new plan." } as const;
  const team = yield* Effect.try({
    try: () => approvalTeam([part]),
    catch: () => "Agent unavailable",
  }).pipe(Effect.orElseSucceed(() => []));
  if (!team[0] || !plan.agents.some((a) => a.id === part.agentId && a.key === team[0]?.key))
    return {
      issue: "The approved specialist, skills or permissions changed. Review a new plan.",
    } as const;
  const registry = yield* Effect.serviceOption(ProviderRegistry);
  if (Option.isNone(registry)) return { issue: "Provider status is unavailable." } as const;
  const providers = yield* registry.value.getProviders;
  const threads = yield* ThreadManagementService;
  for (const m of plan.limits.models) {
    const instanceId = ProviderInstanceId.make(m.instanceId);
    if (
      part.execution?.provider &&
      (m.instanceId !== part.execution.provider || m.model !== part.execution.model)
    )
      continue;
    const provider = providers.find((p) => p.instanceId === instanceId);
    if ((part.consultation || part.reviewRole==="review") && provider?.driver!=="claudeAgent" && provider?.driver!=="opencode")continue;
    if (
      !provider ||
      providerCheck(provider, m.model, now) ||
      !provider.models.some((row) => row.slug === m.model)
    )
      continue;
    if (
      !(yield* threads.isProviderInstanceEnabledForProject({
        projectId: manager.projectId,
        instanceId,
      }))
    )
      continue;
    return { model: { instanceId, model: TrimmedNonEmptyString.make(m.model) } } as const;
  }
  return {
    issue: "Waiting for an approved model. Review project routing or provider availability.",
  } as const;
});
