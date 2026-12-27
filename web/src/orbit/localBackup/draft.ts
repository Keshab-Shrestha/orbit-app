import type { LocalBackupCheck, LocalBackupConfig, LocalBackupConfigInput } from "../api";
import type { OrbitStatusTone } from "../ui";

/** The server fields as the user types them. */
export interface ConfigDraft {
  readonly url: string;
  readonly model: string;
  readonly timeout: string;
  /** Empty means "leave the stored key as it is". */
  readonly key: string;
}

export function draftOf(config: LocalBackupConfig): ConfigDraft {
  return { url: config.url, model: config.model, timeout: String(config.timeoutSeconds), key: "" };
}

export function isChanged(draft: ConfigDraft, config: LocalBackupConfig): boolean {
  return (
    draft.url !== config.url ||
    draft.model !== config.model ||
    draft.timeout !== String(config.timeoutSeconds) ||
    draft.key !== ""
  );
}

export function toInput(draft: ConfigDraft): LocalBackupConfigInput {
  const base = { url: draft.url.trim(), model: draft.model.trim(), timeoutSeconds: Number(draft.timeout) };
  return draft.key === "" ? base : { ...base, key: draft.key };
}

export const CHECK_STATUS: Record<LocalBackupCheck, { tone: OrbitStatusTone; word: string }> = {
  unchecked: { tone: "idle", word: "Not checked" },
  reachable: { tone: "success", word: "Reachable" },
  unreachable: { tone: "danger", word: "Not reachable" },
};

/** "0.85 s", from milliseconds. */
export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)} s`;
}
