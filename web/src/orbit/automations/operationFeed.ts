import {isPhoneGateway} from "../phoneGateway";
import { useSyncExternalStore } from "react";
import type { OperationSummary } from "@orbit/shared/operation";
import { macDesktop, computerName } from "../../lib/macDefaults";

export async function operationRequest<T>(input: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/rag/operations", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    throw new Error(info?.error ?? `Operations unavailable. Check the ${computerName} connection.`);
  }
  return response.json();
}
type Feed = { rows: OperationSummary[]; now: number; offline: boolean };
const empty: Feed = { rows: [], now: 0, offline: false };
let value = empty;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let pending: AbortController | undefined;
export async function refreshOperations(force = true) {
  if (!listeners.size || (!force && pending)) return;
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  const timeout = setTimeout(() => controller.abort(), 12000);
  const fresh = await operationRequest<Feed>({ action: "list" }, controller.signal).catch(
    () => null,
  );
  clearTimeout(timeout);
  if (pending !== controller) return;
  pending = undefined;
  value =
    fresh && Array.isArray(fresh.rows) ? { ...fresh, offline: false } : { ...empty, offline: true };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshOperations();
    timer = setInterval(() => void refreshOperations(false), 5000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      pending?.abort();
      pending = undefined;
      value = empty;
    }
  };
}
const none = () => () => {};
const read = () => value;
const blank = () => empty;
export function useOperations(enabled = true) {
  const active = (macDesktop||isPhoneGateway()) && enabled;
  return useSyncExternalStore(active ? subscribe : none, active ? read : blank, blank);
}
