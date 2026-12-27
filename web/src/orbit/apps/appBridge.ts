// The window side of `window.orbit` (ADR-076). One call from one app page becomes one call to the Apps API, for the app that owns the iframe.
// Every field comes from the page, so every field is checked here. The store checks the limits again (64 notes, 16 KB a value).
import type { AppsApi } from "../api";

export type BridgeOp = "storage.get" | "storage.set" | "storage.remove" | "storage.list" | "ask";
const OPS: ReadonlySet<string> = new Set<BridgeOp>(["storage.get", "storage.set", "storage.remove", "storage.list", "ask"]);

export interface BridgeApp {
  readonly id: string;
  readonly canAsk: boolean;
}

/** What the window posts back into the page. */
export type BridgeReply =
  | { readonly orbitReply: 1; readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly orbitReply: 1; readonly id: number; readonly ok: false; readonly error: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const fail = (id: number, error: string): BridgeReply => ({ orbitReply: 1, id, ok: false, error });
const done = (id: number, value: unknown): BridgeReply => ({ orbitReply: 1, id, ok: true, value });

const message = (cause: unknown): string => (cause instanceof Error ? cause.message.replace(/^Orbit:\s*/, "") : "The call failed.");

/**
 * Handles one message from an app page. Returns the reply, or `null` when the message is not a bridge call at all (the window ignores it).
 * `app` is the app of the iframe that sent the message. Nothing in `data` can name another app.
 */
export async function handleBridgeMessage(api: AppsApi, app: BridgeApp, data: unknown): Promise<BridgeReply | null> {
  if (!isRecord(data) || data.orbitApp !== 1) return null;
  const { id, op, args } = data;
  if (typeof id !== "number" || !Number.isSafeInteger(id)) return null;
  if (typeof op !== "string" || !OPS.has(op)) return fail(id, `orbit.${String(op).slice(0, 40)} is not something an app can do.`);
  const input = isRecord(args) ? args : {};
  try {
    if (op === "storage.list") return done(id, await api.notes.keys(app.id));
    if (op === "ask") {
      if (!app.canAsk) return fail(id, "This app may not ask Orbit. The owner must allow it.");
      return fail(id, "Asking Orbit is not available yet.");
    }
    const key = input.key;
    if (typeof key !== "string" || key === "") return fail(id, "A key is a text of 1 to 100 characters.");
    if (op === "storage.get") return done(id, await api.notes.get(app.id, key));
    if (op === "storage.remove") {
      await api.notes.remove(app.id, key);
      return done(id, null);
    }
    const value = input.value;
    if (typeof value !== "string") return fail(id, "A value is a text. Use JSON.stringify for other data.");
    await api.notes.set(app.id, key, value);
    return done(id, null);
  } catch (cause) {
    return fail(id, message(cause));
  }
}
