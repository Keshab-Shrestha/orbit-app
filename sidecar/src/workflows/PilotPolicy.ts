import { ProviderInstanceId } from "@orbit/contracts";
import {
  pilotKey,
  requirementsForStep,
  type PilotLimits,
  type PilotModel,
} from "@orbit/shared/workflowPlan";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import { transferGuard } from "./WorkflowTransfer.ts";
import type { WorkflowIdea } from "@orbit/shared/workflowPlan";
import { workflowSignature, roster, memberKey, type DB } from "./OperationStore.ts";
import { workflowUsage } from "./WorkflowInsights.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";

type Step = { agentId: string; prompt: string };
type Config = {
  limits: PilotLimits;
  model: PilotModel | null;
  write: boolean;
  agents: string[];
  workspace: string;
};
export const signature = workflowSignature;
const originalIdea = (text: string): WorkflowIdea => JSON.parse(text);
export function identities(steps: readonly Step[]) {
  const members = roster();
  return steps.map((step) => {
    const member = members.find((m) => m.id === step.agentId);
    return member && member.status !== "paused" && member.status !== "failed"
      ? memberKey(member)
      : "";
  });
}
export const encodeConfig = (value: Config) => JSON.stringify(value);
const decode = (s: string): Config => JSON.parse(s);
export const pilotPolicy = Effect.fn("workflow.pilotPolicy")(function* (
  db: DB,
  run: {
    projectId: string;
    startedAt?: string;
    steps: readonly (Step & { id: string; dependsOn?: readonly string[] })[];
    taskIds: readonly (string | null)[];
    cancelledSteps?: readonly number[];
  },
  checkout: string,
) {
  const id = pilotKey(run.steps[0]?.id ?? "");
  const error = (issue: string) => ({ issue }) as const;
  if (
    !id ||
    run.steps.some(
      (s, i) =>
        s.id !== "pilot_" + id + "_" + i ||
        (s.dependsOn !== undefined && s.dependsOn.join() !== (i ? run.steps[i - 1]!.id : "")),
    ) ||
    run.cancelledSteps?.length
  )
    return error("The approved sequence changed. Review a fresh sample.");
  const [row] = yield* db<{
    config: string;
    signature: string;
    baseline: string;
  }>`SELECT config,signature,baseline FROM mac_workflow_pilots WHERE id=${id} AND project=${run.projectId} AND passed=1 AND accepted=1`;
  if (!row || signature(run.steps) !== row.signature)
    return error("Review the edited workflow in a new pilot before running.");
  const config = decode(row.config);
  const idea = originalIdea(row.baseline);
  if (idea.transfer) {
    const issue = yield* transferGuard(db, idea, run.steps, config.write);
    if (issue) return error(issue);
  }
  const agents = yield* Effect.try({
    try: () => identities(run.steps),
    catch: () => "Agent access unavailable",
  });
  if (
    agents.some((a, i) => !a || config.agents[i] !== a) ||
    config.workspace !== (yield* Effect.promise(() => workspaceStamp(checkout)))
  )
    return error("Agent permissions, skills or the original folder changed. Review a new sample.");
  const { minutes, tokens, dollars, perMillion } = config.limits;
  const start = Date.parse(run.startedAt ?? "");
  if (!Number.isFinite(start) || (yield* Clock.currentTimeMillis) - start >= minutes * 60000)
    return error("Workflow time limit reached. No further steps started.");
  const tasks = run.taskIds.filter((t): t is string => !!t);
  if (tasks.length && (tokens || dollars)) {
    const usage = yield* workflowUsage(db, run.projectId, tasks);
    const counts = tasks.map((task) => usage.find((row) => row.task === task)?.tokens);
    if (counts.some((n) => n == null))
      return error(
        "Token usage could not be confirmed. Review the budget before starting more work.",
      );
    const used = counts.reduce<number>((s, n) => s + (n ?? 0), 0);
    if ((tokens && used >= tokens) || (dollars && (used * perMillion) / 1000000 >= dollars))
      return error("Workflow budget reached. Remaining steps were not started.");
  }
  return {
    write: config.write,
    model: config.model
      ? { model: config.model.model, instanceId: ProviderInstanceId.make(config.model.instanceId) }
      : undefined,
  };
});
export const stepConsent = Effect.fn("workflow.stepConsent")(function* (
  db: DB,
  project: string,
  run: string,
  step: number,
  steps: readonly Step[],
) {
  const key = signature(steps);
  const now = yield* Clock.currentTimeMillis;
  yield* db`INSERT OR IGNORE INTO mac_workflow_consent(project,run,step,signature,created) VALUES(${project},${run},${step},${key},${now})`;
  const [record] = yield* db<{
    decision: number;
  }>`SELECT decision FROM mac_workflow_consent WHERE project=${project} AND run=${run} AND step=${step} AND signature=${key}`;
  return record?.decision ?? -1;
});

export function validSteps(steps: readonly Step[], write: boolean) {
  const files = new Set<string>();
  for (const step of steps) {
    const requirements = requirementsForStep(step.prompt);
    if (
      !step.agentId ||
      !step.prompt.trim() ||
      requirements.invalid ||
      !requirements.checks.length ||
      requirements.checks.some((c) => c.length < 8) ||
      (!write && requirements.files.length)
    )
      return false;
    for (const file of requirements.files) {
      if (files.has(file.toLowerCase())) return false;
      files.add(file.toLowerCase());
    }
  }
  return steps.length > 0 && steps.length <= 8;
}
