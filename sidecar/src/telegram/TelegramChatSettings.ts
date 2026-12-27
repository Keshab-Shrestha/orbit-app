import type { TelegramMode, TelegramModelRef, TelegramPower } from "@orbit/contracts";

import { readConfigKey, writeConfigKey } from "./TelegramAllowList.ts";

// ADR-104. The owner's choices for Telegram chats. They live in config.json next to the allow-list. No token, no message.

export interface TelegramChatSettings {
  readonly mode: TelegramMode;
  readonly power: TelegramPower;
  /** Null is the scratch folder. */
  readonly projectId: string | null;
  /** Null is the default model of the server settings. */
  readonly modelSelection: TelegramModelRef | null;
}

export const DEFAULT_CHAT_SETTINGS: TelegramChatSettings = {
  mode: "chat",
  // The owner chose this default on purpose (ADR-104).
  power: "full-access",
  projectId: null,
  modelSelection: null,
};

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

export const readChatSettings = (dir: string): TelegramChatSettings => {
  const raw = readConfigKey(dir, "chat");
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const model = typeof o.modelSelection === "object" && o.modelSelection !== null ? (o.modelSelection as Record<string, unknown>) : null;
  const instanceId = text(model?.instanceId, 128);
  const modelName = text(model?.model, 256);
  return {
    mode: o.mode === "drafts" ? "drafts" : DEFAULT_CHAT_SETTINGS.mode,
    power: o.power === "approval-required" ? "approval-required" : DEFAULT_CHAT_SETTINGS.power,
    projectId: text(o.projectId, 256),
    modelSelection:
      instanceId !== null && modelName !== null ? ({ instanceId, model: modelName } as TelegramModelRef) : null,
  };
};

export const writeChatSettings = (dir: string, settings: TelegramChatSettings): void =>
  writeConfigKey(dir, "chat", settings);
