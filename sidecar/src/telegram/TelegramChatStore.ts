// @effect-diagnostics nodeBuiltinImport:off - one small state file, mode 0600 (ADR-104).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import type { TelegramModelRef } from "@orbit/contracts";

import { writePrivateJson } from "./TelegramAllowList.ts";

// ADR-104. Which Orbit thread a Telegram chat uses today. The file holds ids and a day only: no message, no token.

export interface ChatEntry {
  /** Local date, yyyy-mm-dd, of the thread. */
  readonly day: string;
  /** Count of the threads of that day before this one. */
  readonly n: number;
  /** Null until a thread exists for `day` and `n`. */
  readonly threadId: string | null;
  readonly projectId: string | null;
  /** Power, project and model of the thread. A change of any of them starts a new thread on the next message. */
  readonly signature: string;
  /** Override for this Telegram chat. Missing or null follows the Telegram settings. */
  readonly modelSelection?: TelegramModelRef | null;
  /** The newest update that this chat finished to handle. Older or equal ones are skipped. */
  readonly lastUpdateId: number;
}

const FILE = "chats.json";
const CHAT_ID = /^-?\d{1,20}$/u;
const isModelRef = (value: unknown): value is TelegramModelRef => {
  if (typeof value !== "object" || value === null) return false;
  const { instanceId, model } = value as Record<string, unknown>;
  return typeof instanceId === "string" && instanceId.length > 0 && instanceId.length <= 128 &&
    typeof model === "string" && model.length > 0 && model.length <= 256;
};

const isEntry = (value: unknown): value is ChatEntry => {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.day === "string" &&
    typeof e.n === "number" &&
    Number.isSafeInteger(e.n) &&
    (e.threadId === null || typeof e.threadId === "string") &&
    (e.projectId === null || typeof e.projectId === "string") &&
    typeof e.signature === "string" &&
    typeof e.lastUpdateId === "number" &&
    Number.isSafeInteger(e.lastUpdateId)
  );
};

export const readChats = (dir: string): ReadonlyMap<string, ChatEntry> => {
  const map = new Map<string, ChatEntry>();
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, FILE), "utf8")) as { chats?: unknown };
    if (typeof parsed.chats !== "object" || parsed.chats === null) return map;
    for (const [chatId, entry] of Object.entries(parsed.chats)) {
      if (CHAT_ID.test(chatId) && isEntry(entry)) {
        map.set(chatId, { ...entry, modelSelection: isModelRef(entry.modelSelection) ? entry.modelSelection : null });
      }
    }
  } catch {
    // No file or a bad file: no chat has a thread yet.
  }
  return map;
};

export const writeChats = (dir: string, chats: ReadonlyMap<string, ChatEntry>): void =>
  writePrivateJson(dir, FILE, { chats: Object.fromEntries(chats) });
