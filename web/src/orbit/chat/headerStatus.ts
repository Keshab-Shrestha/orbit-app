export type HeaderTone = "live" | "warn" | "ok";

export interface HeaderStatus {
  readonly tone: HeaderTone;
  /** Always shown next to the dot: colour is never the only signal. */
  readonly label: string;
}

/** What the header status says. A waiting approval or question wins over running. */
export function headerStatus(input: { needsYou: boolean; working: boolean }): HeaderStatus {
  if (input.needsYou) return { tone: "warn", label: "Needs you" };
  if (input.working) return { tone: "live", label: "Working" };
  return { tone: "ok", label: "Ready" };
}
