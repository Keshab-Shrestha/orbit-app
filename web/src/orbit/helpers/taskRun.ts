import { TrimmedNonEmptyString } from "@orbit/contracts";

import { stateOfStatus } from "@orbit/shared/projectDelivery";

import type { OrbitStatusTone } from "../ui";

// ADR-077. Pure helpers of the task run: the first message of a run, and the words for the state of its thread.

export interface TaskRunPromptInput {
  readonly agentName: string | null;
  /** The Markdown soul of the agent. */
  readonly soul: string | null;
  readonly title: string;
  readonly detail: string;
  /** ADR-116. The block of recalled facts (see `pickRecall`). Absent or empty: the prompt is as before. */
  readonly memory?: string;
}

/** The first message of a run: who the agent is (its soul), then the task. Empty parts are left out. */
export function taskRunPrompt(input: TaskRunPromptInput): string {
  const parts: string[] = [];
  if (input.agentName) parts.push(`You are ${input.agentName}.`);
  const soul = input.soul?.trim();
  if (soul) parts.push(`Soul:\n${soul}`);
  const memory = input.memory?.trim();
  if (memory) parts.push(memory);
  const detail = input.detail.trim();
  parts.push(`Task: ${input.title.trim()}${detail ? `\n\n${detail}` : ""}`);
  return parts.join("\n\n");
}

export interface RunView {
  readonly label: string;
  readonly tone: OrbitStatusTone;
  /** True while the agent works or waits. A new run is refused then. */
  readonly active: boolean;
}

/** The words for a thread status. `needsYou` is true when the thread waits for the owner's answer. */
export function runView(status: string | undefined, needsYou: boolean): RunView {
  if (status === undefined) return { label: "Thread not loaded", tone: "idle", active: false };
  if (needsYou) return { label: "Needs you", tone: "warn", active: true };
  switch (stateOfStatus(status, needsYou)) {
    case "working":
      if (status === "running") return { label: "Running", tone: "live", active: true };
      if (status === "waiting") return { label: "Waiting", tone: "warn", active: true };
      return { label: "Starting", tone: "live", active: true };
    case "failed":
      return { label: "Failed", tone: "danger", active: false };
    case "stopped":
      return { label: "Stopped", tone: "idle", active: false };
    default:
      return { label: "Done", tone: "success", active: false };
  }
}

/** ADR-111. A run that works in its own git worktree, cut from the current checkout. It never clashes with another run. */
export const OWN_WORKTREE_STRATEGY = { type: "worktree", baseRef: TrimmedNonEmptyString.make("HEAD") } as const;

/** True when the sidecar refused a run because another run already works in the project folder (ADR-111). */
export function isWorkspaceBusy(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && (cause as { readonly reason?: unknown }).reason === "workspace_busy";
}
