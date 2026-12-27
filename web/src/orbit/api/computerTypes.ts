// Types of the Computer area (ADR-036, ADR-037, ADR-038). Wire names follow core/API.md, "Computer control".
// Stage 3 adds native read-only text. Input stays disabled; the audit never holds text, labels or the goal.

import type { IsoTime } from "./types";

export interface ComputerSettings {
  readonly enabled: boolean;
  readonly maxSteps: number;
  readonly maxMinutes: number;
  readonly haltChord: string;
  readonly typedTextPreviewChars: number;
  /** Off by default. One of several gates for live input (ADR-053). */
  readonly liveInput: boolean;
  /** ADR-061: stop the session when the owner touches the keyboard or mouse. On unless the owner turns it off. */
  readonly takeoverStop: boolean;
}

export type ComputerSettingsPatch = Partial<ComputerSettings>;

export type ComputerBackend = "dry_run" | "read_only" | "live" | (string & {});

export type ComputerPermissionState = "not_checked" | (string & {});

export interface ComputerActiveSession {
  readonly id: string;
  readonly phase: "awaiting_start" | "active";
  readonly stepsUsed: number;
  readonly tainted: boolean;
}

export interface ComputerStatus {
  readonly enabled: boolean;
  readonly live: boolean;
  readonly backend: ComputerBackend;
  /** Absent in older replies: read as off. */
  readonly liveInput?: boolean;
  /** The gates that are not met, as codes. The service sends one code or null. The client decoder makes a list. */
  readonly liveMissing?: ReadonlyArray<string>;
  /** Bundle ids that live input may touch. */
  readonly targetLock?: ReadonlyArray<string>;
  readonly permissions: {
    readonly accessibility: ComputerPermissionState;
    readonly screenRecording: ComputerPermissionState;
  };
  /** ADR-061: the takeover watch of the open session. `state` is idle, off, watching or unavailable (then `code` says why). */
  readonly takeover?: { readonly setting: boolean; readonly state: string; readonly code?: string | null };
  readonly helper?: { readonly available: boolean; readonly haltReady: boolean };
  /** Only while a session waits for its start answer or runs. */
  readonly activeSession?: ComputerActiveSession;
}

export interface ComputerAuditRow {
  readonly id: number;
  readonly at: IsoTime;
  readonly sessionId: string;
  readonly step: number;
  readonly actionKind: string;
  readonly appName: string | null;
  readonly verdict: string;
  readonly code: string;
  readonly effect: string | null;
  /** ADR-060: content-free timing in ms. Null for an old row or a row with no driver call. */
  readonly driverMs?: number | null;
  readonly stepMs?: number | null;
}

export interface ComputerPerformanceRow {
  sessionId: string;
  startedAt: string;
  elapsedMs: number;
  workMs: number | null;
  driverMs: number | null;
  waitMs?: number;
  ended: boolean;
  stopCode?: string | null;
  prevented?: number;
  plannerUsd?: number | null;
  execution?: { route: string; result: string; turns: number | null; input:number|null; output:number|null; read:number|null; write:number|null };
  actions: number;
  failed: number;
  noop: number;
  unverified: number;
  cycles: number;
  repeated?: number;
  instant?: number;
  confirmed?: number;
  recipes?: number;
  reused?: number;
  usage?: { turns: number; input: number; output: number; read: number; write: number; reportedUsd?: number | null; usd: number | null };
}

export interface ComputerApi {
  performance?(): Promise<ReadonlyArray<ComputerPerformanceRow>>;
  status(): Promise<ComputerStatus>;
  requestPermissions(): Promise<ComputerStatus>;
  settings(): Promise<ComputerSettings>;
  /** Rejects with `invalid_input` (and the field name in the message) for a value the service refuses. */
  updateSettings(patch: ComputerSettingsPatch): Promise<ComputerSettings>;
  /** Newest first. The service keeps up to 200 rows. */
  audit(): Promise<ReadonlyArray<ComputerAuditRow>>;
}
