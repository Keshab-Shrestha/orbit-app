import { scopeProjectRef, scopeThreadRef } from "@orbit/client-runtime/environment";
import { ProjectId, ThreadId, type EnvironmentId, type GoalPortion } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { showToast } from "../knowledge/Toast";
import { lacksProof, proofWord, type ProofPart } from "./proofModel";

// ADR-185. Each project has one bot. The owner talks with it in many chats. All its chats share the project notes and one job list.

export interface BotPart {
  /** The id of the worker. */
  readonly agent: string;
  readonly name: string;
  readonly title: string;
  readonly state: "waiting" | "queued" | "running" | "completed" | "needs_attention" | null;
  readonly retrying: boolean;
  readonly proof: NonNullable<GoalPortion["proof"]> | null;
  readonly proved: NonNullable<GoalPortion["proved"]> | null;
  readonly reviewed: boolean;
  /** The chat of the worker, or null before the part starts. */
  readonly thread: string | null;
}
export interface BotJob {
  readonly id: string;
  readonly title: string;
  /** The chat that planned the job. */
  readonly thread: string;
  readonly status: "planning" | "proposed" | "approved" | "stopped";
  readonly open: boolean;
  readonly updated: string;
  readonly parts: ReadonlyArray<BotPart>;
  /** Why Orbit held the plan for the owner. Absent from a service that is older than the risk check. */
  readonly risks?: ReadonlyArray<string>;
  /** What the owner said about the finished job, or null. */
  readonly rating?: "good" | "fix" | null;
}
/** One line of the guide: what the owner decided once. A waiting line is a proposal of the bot. */
export interface GuideLine {
  readonly id: number;
  readonly kind: "principle" | "goal" | "research";
  readonly text: string;
  readonly waiting: boolean;
  /** The chat of the proposal, or null when the owner wrote the line. */
  readonly thread: string | null;
}
/** What may wake the bot, and what Orbit did about it. */
export interface BotWakes {
  readonly pulls: boolean;
  readonly issues: boolean;
  /** The time of the morning check, or an empty text for off. */
  readonly morning: string;
  readonly looked: number | null;
  readonly problem: string;
  readonly perDay: number;
  /** How many times Orbit woke the bot today. */
  readonly today: number;
}
export interface Bot {
  readonly project: string;
  readonly projectName: string;
  readonly name: string;
  readonly rules: string;
  readonly ask: boolean;
  readonly retry: boolean;
  readonly chats: ReadonlyArray<string>;
  readonly wake: BotWakes;
  readonly guide: ReadonlyArray<GuideLine>;
  readonly jobs: ReadonlyArray<BotJob>;
  /** Jobs that the bot does itself. They have no parts. A brief that waits for Build, or that the bot builds now, is open and comes first. */
  readonly small: ReadonlyArray<BotJob>;
}

const REFRESH_MS = 5000;
const NO_BOTS: ReadonlyArray<Bot> = [];
export interface BotSettings {
  readonly name?: string; readonly rules?: string; readonly ask?: boolean; readonly retry?: boolean;
  readonly pulls?: boolean; readonly issues?: boolean; readonly morning?: string;
}
type Fields =
  | { readonly action: "list" }
  | { readonly action: "chat"; readonly project: string; readonly thread: string }
  | { readonly action: "guide"; readonly project: string; readonly op: "add" | "keep" | "drop"; readonly kind?: GuideLine["kind"]; readonly text?: string; readonly line?: number }
  | { readonly action: "rate"; readonly project: string; readonly job: string; readonly rating: "good" | "fix" | "none" }
  | ({ readonly action: "save"; readonly project: string } & BotSettings);

let bots: ReadonlyArray<Bot> | null = null;
let seen = "";
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

/** Sends one request. Each answer holds all bots, so every view shows the same state. */
export async function botRequest(fields: Fields): Promise<void> {
  const response = await fetch("/api/rag/project-bots", {
    signal: AbortSignal.timeout(9000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
    cache: "no-store",
    redirect: "error",
  });
  const text = await response.text();
  const value = (text.startsWith("{") ? JSON.parse(text) : {}) as { bots?: ReadonlyArray<Bot>; error?: string };
  if (!response.ok || !value.bots) throw new Error(value.error ?? "The project bots are not available. Check the connection to Orbit.");
  if (text === seen) return;
  seen = text;
  // In a source run the page can be newer than the server, which then sends no guide.
  show(value.bots.map((bot) => ({ ...bot, guide: bot.guide ?? [], small: bot.small ?? [] })));
}

// The next round tries again, so a missed round needs no message.
export const refreshBots = () => {
  if (!document.hidden) botRequest({ action: "list" }).catch(() => undefined);
};
const subscribe = (listener: () => void) => {
  if (listeners.size === 0) {
    refreshBots();
    timer = setInterval(refreshBots, REFRESH_MS);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearInterval(timer);
  };
};
const read = () => bots ?? NO_BOTS;

export const useBots = (): ReadonlyArray<Bot> => useSyncExternalStore(subscribe, read);

const botOfThread = (thread: string | undefined): Bot | null => (thread ? read().find((bot) => bot.chats.includes(thread)) : undefined) ?? null;
/** The bot of a chat, or null for a chat without a bot. */
export const useBotOfChat = (thread: string | undefined): Bot | null => useSyncExternalStore(subscribe, () => botOfThread(thread));
/** The same without a subscription, for code outside React. */
export const isBotChat = (thread: string): boolean => botOfThread(thread) !== null;

export type BotState = "working" | "waiting" | "failed" | "idle";
export const jobState = (job: BotJob): BotState => {
  if (job.status === "proposed") return "waiting";
  if (!job.open) return "idle";
  if (job.parts.some((part) => part.state === "needs_attention" && !part.retrying)) return "failed";
  return "working";
};
/** All jobs, for workers and for the bot itself. Open jobs come first. */
export const allJobs = (bot: Bot): ReadonlyArray<BotJob> => {
  const rows = [...bot.jobs, ...bot.small].toSorted((a, b) => b.updated.localeCompare(a.updated));
  return [...rows.filter((job) => job.open), ...rows.filter((job) => !job.open)];
};
export const botState = (bot: Bot): BotState => {
  const states = allJobs(bot).map(jobState);
  return (["waiting", "failed", "working"] as const).find((state) => states.includes(state)) ?? "idle";
};
/** One word for each state, in every view. */
export const STATE_WORDS = { waiting: "Plan ready", failed: "Stopped", working: "Working", idle: "Done" } as const;

const isStopped = (part: BotPart) => part.state === "needs_attention" && !part.retrying;
/** The parts that workers do now, and the parts that stopped. */
export const openParts = (bot: Bot) => {
  const parts = bot.jobs.filter((job) => job.open).flatMap((job) => job.parts);
  return { busy: parts.filter((part) => part.state === "running" || part.retrying), stopped: parts.filter(isStopped) };
};
export const stoppedPart = (job: BotJob): BotPart | undefined => job.parts.find(isStopped);

export const partProof = (part: BotPart): ProofPart => ({ ...part, done: part.state === "completed" });
export const jobWord = (job: BotJob): string => {
  if (job.status === "stopped") return "Stopped by you";
  const state = jobState(job);
  return state === "idle" && job.parts.some((part) => lacksProof(partProof(part))) ? "No proof" : STATE_WORDS[state];
};
/** The color of a job. A finished job without its proof still needs a look. */
export const jobTone = (job: BotJob): BotState => (jobWord(job) === "No proof" ? "waiting" : jobState(job));
const PART_WORDS = { waiting: "Waiting", queued: "Queued", running: "Working", completed: "Done", needs_attention: "Stopped" } as const;
export const partWord = (part: BotPart): string =>
  part.state === "completed" ? proofWord(partProof(part)) : part.retrying ? "Trying again" : part.state ? PART_WORDS[part.state] : "Not started";
/** The color of a part: finished with proof, no proof, stopped or at work. */
export const partState = (part: BotPart): BotState | undefined => {
  if (part.state === "completed") return lacksProof(partProof(part)) ? "waiting" : "idle";
  if (isStopped(part)) return "failed";
  return part.state === "running" || part.retrying ? "working" : undefined;
};

const plansOf = (bot: Bot) => allJobs(bot).filter((job) => jobState(job) === "waiting").length;

/** The most important state of a bot in one or two words, or null when nothing is open. */
export function botLine(bot: Bot): string | null {
  const plans = plansOf(bot);
  const { busy, stopped } = openParts(bot);
  if (plans) return plans === 1 ? STATE_WORDS.waiting : `${plans} plans ready`;
  if (stopped.length) return `${stopped.length} stopped`;
  const working = busy.length + bot.small.filter((job) => jobState(job) === "working").length;
  if (working) return `${working} working`;
  return bot.jobs.some((job) => job.open) ? "Queued" : null;
}

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** "One worker", "12 parts". */
export const counted = (count: number, word: string): string => `${NUMBERS[count] ?? count} ${word}${count === 1 ? "" : "s"}`;
const names = new Intl.ListFormat("en", { type: "conjunction" });
export const nameList = (parts: ReadonlyArray<BotPart>): string => names.format(new Set(parts.map((part) => part.name)));

/** What the bot does now, in one line. The decisions have their own list, so a bot that only waits for the owner has no line. */
export function botSentence(bot: Bot): string {
  const { busy } = openParts(bot);
  if (busy.length) return `${counted(busy.length, "worker")} ${busy.length === 1 ? "is" : "are"} busy.`;
  if (bot.small.some((job) => jobState(job) === "working")) return "The bot works on a job itself.";
  if (bot.small.some((job) => jobState(job) === "waiting")) return "A brief waits for you. Open its chat and press Build.";
  if (bot.guide.some((line) => line.waiting) || bot.jobs.some((job) => ["waiting", "failed"].includes(jobState(job)))) return "";
  if (bot.jobs.some((job) => job.open)) return "The work is queued.";
  if (bot.jobs.length || bot.small.length) return "All work is done.";
  return bot.ask ? "Say what you want. Small jobs start at once. For larger work you see a plan first." : "Say what you want. Safe work starts at once. A risky plan waits for your OK.";
}

/** The owner gave the bot its own name. The default name comes from the project. */
export const hasOwnName = (bot: Bot): boolean => bot.name !== `${bot.projectName} bot`;
/** The name inside a sentence: "the website bot", or its own name. */
export const nameInText = (bot: Bot): string => (hasOwnName(bot) ? bot.name : `the ${bot.name}`);

function show(next: ReadonlyArray<Bot>): void {
  bots = next;
  for (const listener of listeners) listener();
}

/** Adds the bot to an empty chat. A chat with messages stays what it is. The window opens at once and Orbit saves it after that. */
export function addChatBot(project: string, thread: string): Promise<void> {
  show(read().map((bot) => (bot.project === project && !bot.chats.includes(thread) ? { ...bot, chats: [...bot.chats, thread] } : bot)));
  seen = "";
  return botRequest({ action: "chat", project, thread }).catch((cause: unknown) => {
    showToast({ text: cause instanceof Error ? cause.message : "The bot of this chat did not change." });
    refreshBots();
  });
}

/** Opens a chat with the bot of a project. An empty chat that waits is used again. */
export function useOpenBotChat(): (project: string, prompt?: string) => Promise<void> {
  const environmentId = usePrimaryEnvironmentId();
  const openThread = useNewThreadHandler();
  return async (project, prompt) => {
    if (environmentId === null) return;
    const opened = await openThread(scopeProjectRef(environmentId as EnvironmentId, ProjectId.make(project)), {
      bot: true, envMode: "local", worktreePath: null, branch: null, startFromOrigin: false,
      ...(prompt === undefined ? {} : { prompt }),
    });
    if (opened) await addChatBot(project, opened.threadId);
  };
}

/** The chats of workers. The jobs of the bot open them, so the chat list holds only the chats of the owner. */
export const workerChats = (all: ReadonlyArray<Bot>): ReadonlySet<string> =>
  new Set(all.flatMap((bot) => bot.jobs.flatMap((job) => job.parts.flatMap((part) => part.thread ?? []))));

/** Opens a chat. With `text`, the message box holds it, and the owner sends it. A text that the owner wrote stays. */
export function useOpenThread(environmentId: EnvironmentId): (thread: string, text?: string) => void {
  const navigate = useNavigate();
  return (thread, text) => {
    const ref = scopeThreadRef(environmentId, ThreadId.make(thread));
    const { getComposerDraft, setPrompt } = useComposerDraftStore.getState();
    if (text && !getComposerDraft(ref)?.prompt.trim()) setPrompt(ref, text);
    void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: ref.threadId } });
  };
}
