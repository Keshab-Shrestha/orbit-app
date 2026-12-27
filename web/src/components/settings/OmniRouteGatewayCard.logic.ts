import type { OmniRouteActionInput, OmniRouteStatus } from "@orbit/contracts";

// ADR-091. What the OmniRoute card shows for each status. No React here, so a test can check each state.

export type OmniRouteChipVariant = "success" | "warning" | "error" | "secondary";

export interface OmniRouteCardView {
  readonly chipLabel: string;
  readonly chipVariant: OmniRouteChipVariant;
  /** The text under the title: the error text, or a hint. */
  readonly note: string | null;
  readonly canStart: boolean;
  readonly canStop: boolean;
  readonly startLabel: string;
  readonly canOpenDashboard: boolean;
  readonly dashboardUrl: string | null;
  readonly keyLabel: string;
  readonly canSaveKey: (draft: string) => boolean;
  readonly canClearKey: boolean;
  readonly connectLabel: string;
  readonly connectAction: OmniRouteActionInput & { readonly action: "connectClaude" | "disconnectClaude" };
  readonly canConnect: boolean;
}

export const OMNIROUTE_IDLE_NOTE = "Start OmniRoute, then paste an API key from its dashboard (Endpoints page).";

/**
 * `status` is null before the first answer. `busy` is true while one action runs, so the buttons wait.
 * A start that runs shows "Starting".
 */
export function omniRouteCardView(
  status: OmniRouteStatus | null,
  busy: boolean,
  starting: boolean,
): OmniRouteCardView {
  const state = starting ? "starting" : (status?.state ?? "stopped");
  const running = state === "running";
  const hasKey = status?.hasApiKey ?? false;
  const connected = status?.connected ?? false;
  const chip =
    state === "running"
      ? { label: "Running", variant: "success" as const }
      : state === "starting"
        ? { label: "Starting", variant: "warning" as const }
        : state === "error"
          ? { label: "Error", variant: "error" as const }
          : { label: "Stopped", variant: "secondary" as const };
  const note =
    state === "error"
      ? (status?.message ?? "OmniRoute could not start.")
      : running || state === "starting"
        ? null
        : hasKey
          ? null
          : OMNIROUTE_IDLE_NOTE;
  return {
    chipLabel: chip.label,
    chipVariant: chip.variant,
    note,
    canStart: !busy && status !== null && (state === "stopped" || state === "error"),
    canStop: !busy && running,
    startLabel: state === "error" ? "Try again" : "Start",
    canOpenDashboard: running && status?.port != null,
    dashboardUrl: running && status?.port != null ? `http://127.0.0.1:${status.port}` : null,
    keyLabel: hasKey ? "Key saved" : "No key saved",
    canSaveKey: (draft) => !busy && draft.trim().length > 0,
    canClearKey: !busy && hasKey,
    connectLabel: connected ? "Remove from chats" : "Use in chats",
    connectAction: { action: connected ? "disconnectClaude" : "connectClaude" },
    canConnect: !busy && status !== null && (connected || hasKey),
  };
}
