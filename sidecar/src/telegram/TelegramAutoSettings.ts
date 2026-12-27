import { readConfigKey, writeConfigKey } from "./TelegramAllowList.ts";

// ADR-105. Two owner choices for the bot. They live in config.json under `auto`. No token, no message.
// `autoStart` is off until the owner turns it on. The owner's click is the consent that ADR-003 needs.

export interface TelegramAutoSettings {
  readonly autoStart: boolean;
  readonly keepAwake: boolean;
}

export const DEFAULT_AUTO_SETTINGS: TelegramAutoSettings = { autoStart: false, keepAwake: false };

export const readAutoSettings = (dir: string): TelegramAutoSettings => {
  const raw = readConfigKey(dir, "auto");
  const o = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return { autoStart: o.autoStart === true, keepAwake: o.keepAwake === true };
};

export const writeAutoSettings = (dir: string, settings: TelegramAutoSettings): void =>
  writeConfigKey(dir, "auto", settings);
