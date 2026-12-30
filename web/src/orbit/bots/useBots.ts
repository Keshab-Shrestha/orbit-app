import { scopeProjectRef } from "@orbit/client-runtime/environment";
import { ProjectId, type EnvironmentId, type GoalPortion } from "@orbit/contracts";
import { useSyncExternalStore } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { showToast } from "../knowledge/Toast";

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
  readonly jobs: ReadonlyArray<BotJob>;
}

const REFRESH_MS = 5000;
const NO_BOTS: ReadonlyArray<Bot> = [];
export interface BotSettings {
  readonly name?: string; readonly rules?: string; readonly ask?: boolean; readonly retry?: boolean;
  readonly pulls?: boolean; readonly issues?: boolean; readonly morning?: string;
}
type Fields =
  | { readonly action: "list" }
  | { readonly action: "chat" | "plain"; readonly project: string; readonly thread: string }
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
  bots = value.bots;
  for (const listener of listeners) listener();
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
export const botState = (bot: Bot): BotState => {
  const states = bot.jobs.map(jobState);
  return (["waiting", "failed", "working"] as const).find((state) => states.includes(state)) ?? "idle";
};
/** What the bot does now, in a few words. */
export function botLine(bot: Bot): string {
  const open = bot.jobs.filter((job) => job.open);
  const plans = open.filter((job) => job.status === "proposed").length;
  const parts = open.flatMap((job) => job.parts);
  const busy = parts.filter((part) => part.state === "running").length;
  const stopped = parts.filter((part) => part.state === "needs_attention" && !part.retrying).length;
  return [
    plans && (plans === 1 ? "Plan ready for you" : `${plans} plans ready for you`),
    stopped && `${stopped} stopped`,
    busy && (busy === 1 ? "1 worker busy" : `${busy} workers busy`),
  ].filter(Boolean).join(" · ") || (open.length ? "Work is queued" : "No open work");
}

/** The owner gave the bot its own name. The default name comes from the project. */
export const hasOwnName = (bot: Bot): boolean => bot.name !== `${bot.projectName} bot`;

/** Adds the bot to an empty chat, or takes it out. A chat with messages stays what it is. */
export const setChatBot = (project: string, thread: string, on: boolean): Promise<void> =>
  botRequest({ action: on ? "chat" : "plain", project, thread }).catch((cause: unknown) =>
    showToast({ text: cause instanceof Error ? cause.message : "The bot of this chat did not change." }));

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
    if (opened) await setChatBot(project, opened.threadId, true);
  };
}

/** The chats of workers. The job in the bot panel opens them, so the chat list holds only the chats of the owner. */
export const workerChats = (all: ReadonlyArray<Bot>): ReadonlySet<string> =>
  new Set(all.flatMap((bot) => bot.jobs.flatMap((job) => job.parts.flatMap((part) => part.thread ?? []))));
