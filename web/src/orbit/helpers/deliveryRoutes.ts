import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { Agent } from "../api";

export const stages = [
  "Triage",
  "Design",
  "Build",
  "Verify",
  "Review",
  "Release",
  "Other",
] as const;
export function suggestedStage(role: string) {
  if (/\b(triage|product|manager|ceo|lead|coordinator)\b/i.test(role)) return "Triage";
  if (/\b(design(er)?|architect|ux|ui)\b/i.test(role)) return "Design";
  if (/\b(qa|quality|test(er|ing)?|verification)\b/i.test(role)) return "Verify";
  if (/\b(review(er)?|audit(or)?|security)\b/i.test(role)) return "Review";
  if (/\b(devops|release|deploy(ment)?|sre)\b/i.test(role)) return "Release";
  if (/\b(engineer(ing)?|developer|programmer|frontend|backend|builder)\b/i.test(role))
    return "Build";
  return "Other";
}
const routesSchema = Schema.Array(
  Schema.Struct({ agent: Schema.String, stage: Schema.String, next: Schema.String }),
);
const empty: typeof routesSchema.Type = [];
export function useDeliveryRoutes(environment: string | null) {
  const [items, set] = useLocalStorage("orbit.delivery.routes.v1:" + environment, empty, routesSchema);
  const index = new Map(items.map((r) => [r.agent, r]));
  function read(a: Agent) {
    const item = index.get(a.id);
    return {
      stage: stages.find((s) => s === item?.stage) ?? suggestedStage(a.role),
      next: item?.next ?? "",
    };
  }
  function save(agent: string, stage: string, next: string) {
    if (!environment) return;
    set((prev) => [...prev.filter((i) => i.agent !== agent), { agent, stage, next }]);
  }
  return { read, save };
}
