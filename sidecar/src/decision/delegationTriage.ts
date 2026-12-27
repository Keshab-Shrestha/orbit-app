// @effect-diagnostics globalTimers:off - The time limit is one plain timer around a call to the local Laya model.
import type { DecisionModel, OrchestrationV2ConversationMessage } from "@orbit/contracts";

import { MAX_TASK_CHARS } from "./roles.ts";

// ADR-182. Laya delegation triage. When the owner writes in a chat they started, a small local model judges whether the request is small ("alone")
// or big ("team"). Only a confident "team" adds one advisory note to the turn. Everything else adds nothing, so a small chat pays no tokens and a
// failure of Laya changes nothing. The note only advises: the model that gets it and the owner still decide, within the scope of the owner’s request.

/** The one question that Laya gets. These short labels were measured on 24 labelled requests: 21 right, at about 40 ms a call. Do not change them. */
export const LAYA_DELEGATION_QUESTION = {
  size: {
    type: "choice",
    instructions: "Is `task` small or big?",
    criteria: {
      alone: "small, one step, one kind of work",
      team: "big, several kinds of work or deliverables",
    },
  },
} as const;

/** The least probability of "team" for a note. */
export const DELEGATION_MIN_TEAM_PROBABILITY = 0.6;
/** A shorter request (after trimming) is never sent to Laya. */
export const MIN_TEXT_CHARS = 20;
/** The most characters of the request that are sent to Laya. */
export const MAX_DELEGATION_TASK_CHARS = MAX_TASK_CHARS;
/** The triage must not hold back the start of a turn. A late answer is dropped. */
export const TRIAGE_TIMEOUT_MS = 1_500;

export type DelegationSize = "alone" | "team";
const SIZES: ReadonlyArray<DelegationSize> = ["alone", "team"];

export type LayaDelegationResult =
  | { readonly ok: true; readonly size: DelegationSize; readonly teamProbability: number }
  | { readonly ok: false };

const isProbability = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

/** Reads `answers.size` of a Laya result. A label that is not known, a probability that is not a number, or a choice that is not the top one is refused. */
export function parseLayaDelegation(answer: unknown): LayaDelegationResult {
  if (typeof answer !== "object" || answer === null) return { ok: false };
  const { choice, probabilities } = answer as { readonly choice?: unknown; readonly probabilities?: unknown };
  if (typeof choice !== "string" || typeof probabilities !== "object" || probabilities === null) return { ok: false };
  const size = SIZES.find((label) => label === choice);
  if (size === undefined) return { ok: false };
  const table = probabilities as Readonly<Record<string, unknown>>;
  const alone = Object.hasOwn(table, "alone") ? table.alone : undefined;
  const team = Object.hasOwn(table, "team") ? table.team : undefined;
  if (!isProbability(alone) || !isProbability(team)) return { ok: false };
  if ((size === "team" ? team : alone) < (size === "team" ? alone : team)) return { ok: false };
  return { ok: true, size, teamProbability: team };
}

/** The note for one turn. `teamProbability` is the share of "team", from 0 to 1. */
export function delegationNote(teamProbability: number): string {
  const pct = Math.round(teamProbability * 100);
  return `Orbit triage (a small local model, advisory): this request looks like a project (${pct}% big). If it needs two or more kinds of work, open the team as the instructions say. The owner's words win.`;
}

/** What one triage did. It never holds the request text. */
export interface TriageOutcome {
  readonly result: "disabled" | "short" | "error" | "timeout" | "unparsed" | "alone" | "below" | "note";
  readonly size?: DelegationSize;
  readonly teamProbability?: number;
  readonly ms: number;
}

export type LayaPredict = (
  state: Readonly<Record<string, unknown>>,
  questions: Readonly<Record<string, unknown>>,
) => Promise<Readonly<Record<string, unknown>>>;

/**
 * The note for one request, or "" for no note. It returns "" when the role is off, when the text is short, and when Laya fails, is late, is unsure or
 * says "alone". It never throws and never waits longer than `timeoutMs`. A late answer is ignored. The request text is cut to `MAX_DELEGATION_TASK_CHARS`.
 */
export async function triageDelegation(input: {
  readonly text: string;
  readonly enabled: boolean;
  readonly predict: LayaPredict;
  readonly timeoutMs?: number;
  /** Gets the outcome only (never the text), for a debug log. */
  readonly onOutcome?: (outcome: TriageOutcome) => void;
}): Promise<string> {
  const started = performance.now();
  const finish = (outcome: Omit<TriageOutcome, "ms">, note: string): string => {
    input.onOutcome?.({ ...outcome, ms: Math.round(performance.now() - started) });
    return note;
  };
  if (!input.enabled) return finish({ result: "disabled" }, "");
  const text = input.text.trim();
  if (text.length < MIN_TEXT_CHARS) return finish({ result: "short" }, "");

  const timeoutMs = input.timeoutMs ?? TRIAGE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  // A promise that fails after the time limit must not become an unhandled rejection: the race has finished with the other side by then.
  const answered = (async () => {
    try {
      return { ok: true as const, answers: await input.predict({ task: text.slice(0, MAX_DELEGATION_TASK_CHARS) }, LAYA_DELEGATION_QUESTION) };
    } catch {
      return { ok: false as const };
    }
  })();
  const winner = await Promise.race([answered, timedOut]);
  if (timer !== undefined) clearTimeout(timer);
  if (winner === "timeout") return finish({ result: "timeout" }, "");
  if (!winner.ok) return finish({ result: "error" }, "");

  const parsed = parseLayaDelegation(winner.answers.size);
  if (!parsed.ok) return finish({ result: "unparsed" }, "");
  if (parsed.size === "alone") return finish({ result: "alone", size: "alone", teamProbability: parsed.teamProbability }, "");
  if (parsed.teamProbability < DELEGATION_MIN_TEAM_PROBABILITY) {
    return finish({ result: "below", size: "team", teamProbability: parsed.teamProbability }, "");
  }
  return finish({ result: "note", size: "team", teamProbability: parsed.teamProbability }, delegationNote(parsed.teamProbability));
}

/**
 * The role is on only when the owner saved it with the Laya provider. A cloud provider would send the owner's chat text out, so the role is ignored
 * for any other provider, whatever a saved or hand-edited settings file says.
 */
export function delegationRoleEnabled(models: Readonly<Record<string, DecisionModel | undefined>> | undefined): boolean {
  if (models === undefined || !Object.hasOwn(models, "delegation")) return false;
  return models.delegation?.provider === "laya";
}

/**
 * True for a message that the owner typed in the app. A message that an agent, a routine, a wake or a linked tool wrote, a notification, and
 * the result of a delegated task are not the owner's words.
 */
export function isOwnerTypedMessage(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "role" | "createdBy" | "creationSource" | "scheduledTaskId" | "senderThreadId" | "linkedSender" | "notification" | "delegatedCompletion"
  >,
): boolean {
  return (
    message.role === "user" &&
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined
  );
}
