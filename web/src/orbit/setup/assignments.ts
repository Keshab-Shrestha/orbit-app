import type { EnvironmentId, ModelSelection, ServerProvider } from "@orbit/contracts";

// Explicit pins are scoped to a Mac engine. No implicit substitution across provider accounts.
export const pinKey = (id: EnvironmentId) => "orbit.mac.quick-model.v1." + id;
export function quickPin(id: EnvironmentId): ModelSelection | null {
  const value = localStorage.getItem(pinKey(id));
  if (!value) return null;
  try {
    const { instanceId, model } = JSON.parse(value);
    if (typeof instanceId === "string" && typeof model === "string" && instanceId && model)
      return { instanceId, model } as ModelSelection;
  } catch {}
  throw Error("The Quick Chat model preference is unreadable. Reset it in Settings → Models.");
}
export function listed(p: ServerProvider) {
  return p.enabled && p.installed && p.status === "ready" && p.auth.status !== "unauthenticated";
}
export function validatePin(selection: ModelSelection, providers: readonly ServerProvider[]) {
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  return provider && listed(provider) && provider.models.some((m) => m.slug === selection.model)
    ? selection
    : null;
}
export function formatModel(selection: ModelSelection | null | undefined) {
  return selection ? selection.instanceId + " · " + selection.model : "Automatic";
}
type Turn = {
  providerThreadId: string;
  ordinal: number;
  model?: string | undefined;
  status: string;
};
export function latestTurn<T extends Turn>(turns: readonly T[], active: string | null | undefined) {
  let latest: T | undefined;
  for (const turn of turns)
    if (turn.providerThreadId === active && (!latest || latest.ordinal < turn.ordinal))
      latest = turn;
  return latest;
}
export function lastReport(turns: readonly Turn[], active: string | null | undefined) {
  const latest = latestTurn(turns, active);
  return latest?.status === "completed" ? latest.model?.trim() || null : null;
}
type Receipt = { role: string; provider: string; requested: string; reported: string; at: number };
let history: readonly Receipt[] = [];
const listeners = new Set<() => void>();
export function noteExecution(
  role: string,
  provider: string,
  requested: string,
  reported: unknown,
  at = Date.now(),
) {
  if (!Number.isFinite(at) || history.some((r) => r.role === role && r.at >= at)) return;
  const actual =
    typeof reported === "string" && reported.trim() ? reported.slice(0, 160) : "Unknown";
  history = [
    { role, provider, requested, reported: actual, at },
    ...history.filter((r) => r.role !== role),
  ].slice(0, 20);
  listeners.forEach((fn) => fn());
}
export function clearReceipts() {
  history = [];
  listeners.forEach((fn) => fn());
}
export const receipts = () => history;
export function listenReceipts(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
