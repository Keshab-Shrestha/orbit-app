// @effect-diagnostics nodeBuiltinImport:off - one small config file, mode 0600 (ADR-103).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { cleanName } from "./TelegramUpdates.ts";

// ADR-103. The allow-list of chats. The file holds chat ids and names only, never the token.

export interface AllowedChat {
  readonly chatId: string;
  readonly label: string;
}

export const ALLOWED_CHATS_MAX = 20;
const CHAT_ID = /^-?\d{1,20}$/u;

export const readAllowList = (dir: string): ReadonlyArray<AllowedChat> => {
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "config.json"), "utf8")) as {
      allowedChats?: unknown;
    };
    if (!Array.isArray(parsed.allowedChats)) return [];
    const chats: AllowedChat[] = [];
    for (const entry of parsed.allowedChats as ReadonlyArray<{ chatId?: unknown; label?: unknown }>) {
      if (typeof entry?.chatId === "string" && CHAT_ID.test(entry.chatId) && typeof entry.label === "string") {
        chats.push({ chatId: entry.chatId, label: cleanName(entry.label) });
      }
    }
    return chats.slice(0, ALLOWED_CHATS_MAX);
  } catch {
    return [];
  }
};

const readJsonObject = (file: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

/** Writes a file through a temporary file, so a crash never leaves half of it. Mode 0600. */
export const writePrivateJson = (dir: string, name: string, value: unknown): void => {
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = NodePath.join(dir, name);
  const temp = `${file}.tmp`;
  NodeFS.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  NodeFS.chmodSync(temp, 0o600);
  NodeFS.renameSync(temp, file);
};

/** One key of config.json. The other keys stay as they are (ADR-104 adds `chat` next to `allowedChats`). */
export const readConfigKey = (dir: string, key: string): unknown => readJsonObject(NodePath.join(dir, "config.json"))[key];

export const writeConfigKey = (dir: string, key: string, value: unknown): void =>
  writePrivateJson(dir, "config.json", { ...readJsonObject(NodePath.join(dir, "config.json")), [key]: value });

export const writeAllowList = (dir: string, chats: ReadonlyArray<AllowedChat>): void =>
  writeConfigKey(dir, "allowedChats", chats);
