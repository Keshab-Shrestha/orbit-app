// Types for the Local text backup page: a fallback chat with a local model server.
export type LocalBackupCheck = "unchecked" | "reachable" | "unreachable";

export interface LocalBackupConfig {
  /** Base URL of the server. Loopback only. */
  readonly url: string;
  readonly model: string;
  readonly timeoutSeconds: number;
  /** True when a key is stored. The key itself is never read back. */
  readonly hasKey: boolean;
}

export interface LocalBackupConfigInput {
  readonly url: string;
  readonly model: string;
  readonly timeoutSeconds: number;
  /** Absent keeps the stored key. An empty string removes it. */
  readonly key?: string;
}

export interface LocalBackupTurn {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
}

export interface LocalBackupUsage {
  /** Time of the whole completion, in milliseconds. */
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface LocalBackupState {
  readonly config: LocalBackupConfig;
  readonly check: LocalBackupCheck;
  /** The temporary conversation. Never saved. */
  readonly messages: ReadonlyArray<LocalBackupTurn>;
  /** Of the last answer, or null. */
  readonly usage: LocalBackupUsage | null;
}
