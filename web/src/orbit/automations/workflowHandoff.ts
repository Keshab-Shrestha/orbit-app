import type { EnvironmentId } from "@orbit/contracts";
export type WorkflowSeed = {
  environment: EnvironmentId;
  project: string;
  text: string;
  name?: string;
  batch?: boolean;
  idea?:import("@orbit/shared/workflowPlan").WorkflowIdea;
  parts?: readonly string[];
};
let pending: { seed: WorkflowSeed; until: number } | undefined;
export function offerWorkflow(seed: WorkflowSeed) {
  const entry = { seed, until: Date.now() + 120000 };
  pending = entry;
  setTimeout(() => {
    if (pending === entry) pending = undefined;
  }, 120000);
}
export function offeredWorkflow(environment: string) {
  return pending && pending.until > Date.now() && pending.seed.environment === environment
    ? pending.seed
    : null;
}
export function consumeWorkflow(seed: WorkflowSeed | null) {
  if (seed === pending?.seed) pending = undefined;
}
