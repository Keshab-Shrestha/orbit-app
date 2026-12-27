// Pure helpers for live input (ADR-053). No React. Wire names follow core/API.md, "Computer control".
import type { ComputerBackend, ComputerSettings, ComputerStatus } from "./computerTypes";

const GATE_SENTENCES: Readonly<Record<string, string>> = {
  setting_off: "Live input is off.",
  driver_missing: "The input driver is not installed.",
  helper_offline: "The screen helper is not connected.",
  permissions_missing: "Orbit needs Accessibility and Screen Recording permission.",
};

/** A plain sentence for a gate code. An unknown code shows as it is. */
export const gateSentence = (code: string): string => GATE_SENTENCES[code] ?? code;

/** The backend as a short label. An unknown value shows as it is. */
export function backendLabel(backend: ComputerBackend): string {
  if (backend === "dry_run") return "Dry run";
  if (backend === "read_only") return "Read-only";
  if (backend === "live") return "Live";
  return backend;
}

/** The backend of an older reply: it had `dry_run` and `read_only` only. */
export function backendFromFlags(fields: { readonly backend?: unknown; readonly dry_run?: unknown; readonly read_only?: unknown }): ComputerBackend {
  if (typeof fields.backend === "string") return fields.backend;
  if (fields.read_only === true) return "read_only";
  return "dry_run";
}

const asStrings = (value: unknown): string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const countOrZero = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

/** Reads a settings reply. A missing `takeoverStop` means off (ADR-066). A missing `liveInput` means off. A missing or odd limit means 0, which is no limit (ADR-058). */
export function decodeComputerSettings(raw: ComputerSettings): ComputerSettings {
  return { ...raw, maxSteps: countOrZero(raw.maxSteps), maxMinutes: countOrZero(raw.maxMinutes), liveInput: raw.liveInput === true, takeoverStop: raw.takeoverStop === true };
}

/** The limits line of a start card. 0 or a missing value means no limit (ADR-058). */
export function limitsText(maxSteps: number | undefined, maxMinutes: number | undefined): string {
  const steps = countOrZero(maxSteps);
  const minutes = countOrZero(maxMinutes);
  if (steps === 0 && minutes === 0) return "No step or time limit.";
  return `Limits: ${steps === 0 ? "no step limit" : `${steps} steps`}, ${minutes === 0 ? "no time limit" : `${minutes} minutes`}.`;
}

/** Reads a status reply. `liveMissing` is one code, a list of codes or null. The result is always a list. */
export function decodeComputerStatus(raw: ComputerStatus): ComputerStatus {
  const r = raw as unknown as Record<string, unknown>;
  return {
    ...raw,
    backend: backendFromFlags(r),
    live: raw.live === true || r.backend === "live",
    liveInput: r.liveInput === true,
    liveMissing: asStrings(r.liveMissing),
    targetLock: asStrings(r.targetLock),
  };
}
