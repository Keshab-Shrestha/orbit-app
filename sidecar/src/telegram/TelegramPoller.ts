// @effect-diagnostics globalTimers:off - the sleep between two tries is one plain timer that an abort cuts short.
import type { TelegramChatEntry, TelegramState } from "@orbit/contracts";

import type { ComputerOutcome } from "../computer/ComputerClient.ts";
import { type ReplyDraftCommand, toReplyDraftCommand } from "../replies/ReplyDraftReply.ts";
import { redactSecrets } from "./redact.ts";
import { ALLOWED_CHATS_MAX, readAllowList, writeAllowList, type AllowedChat } from "./TelegramAllowList.ts";
import {
  createTelegramClient,
  TELEGRAM_DEFAULT_BASE_URL,
  type TelegramCallResult,
  type TelegramClient,
} from "./TelegramClient.ts";
import { createTelegramChat, type ChatTuning, type TelegramChat } from "./TelegramChat.ts";
import { readChatSettings, writeChatSettings, type TelegramChatSettings } from "./TelegramChatSettings.ts";
import { cleanName, parseCallback, parseMessage, updateIdOf } from "./TelegramUpdates.ts";
import type { ThreadApi } from "./ThreadApi.ts";

// ADR-103. The Telegram poll loop and the rules for each update. Deterministic code decides (allow-list, caps). No model.
// A message is saved as a reply draft with a placeholder text. Nothing is sent to a third party except one fixed acknowledgement
// to the chat that wrote to the bot. The token lives in the closure of one start and is never part of a status or a log line.

export const DRAFT_PLACEHOLDER = "Draft not written yet. Edit this text and use Insert.";
export const ACK_TEXT = "Saved to Orbit Replies.";
export const TOKEN_REJECTED = "Telegram rejected the bot token.";
const UNREACHABLE = "Could not reach Telegram. Check the network and click Start.";

/** One fixed Orbit text for each way a call can fail. A status number or a plain error code is the only detail. */
export const failureText = (result: Extract<TelegramCallResult, { ok: false }>): string => {
  switch (result.reason) {
    case "unauthorized":
      return TOKEN_REJECTED;
    case "timeout":
      return "Telegram did not answer in time. Check the network and click Start.";
    case "rate_limited":
      return "Telegram asks you to wait. Click Start again in a minute.";
    case "http":
      return `Telegram answered with an error (HTTP ${result.status ?? "unknown"}). Check the bot token and click Start.`;
    case "bad_body":
      return "Telegram sent an answer that Orbit could not read. Click Start to try again.";
    case "network":
      return result.code === null
        ? UNREACHABLE
        : `Could not reach Telegram (${result.code}). Check the network and click Start.`;
    case "aborted":
      return UNREACHABLE;
  }
};
const GAVE_UP = "Telegram did not answer for 5 minutes. Click Start to try again.";
const TOO_MANY_CHATS = `You can allow at most ${ALLOWED_CHATS_MAX} chats. Remove one first.`;
const PRIVATE_ONLY = "Only a private chat with the bot can be allowed.";

export const PENDING_MAX = 5;
export const DRAFTS_PER_MINUTE = 20;
const MINUTE_MS = 60_000;
const ACK_GAP_MS = 1_000;
const FROM_MAX = 120;
const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
const FAILURE_LIMIT_MS = 5 * 60_000;
const POLL_TIMEOUT_SEC = 30;
const POLL_CALL_MARGIN_MS = 5_000;
const SHORT_CALL_MS = 10_000;

export type DraftOutcome = "created" | "known" | "full" | "invalid" | "unavailable";

/** The helper-socket reply of `reply_draft` as one word. */
export const draftOutcomeOf = (outcome: ComputerOutcome): DraftOutcome => {
  if (outcome.kind === "unavailable") return "unavailable";
  const reply = outcome.reply;
  if (reply.ok !== true) return reply.code === "BAD_REQUEST" ? "invalid" : "unavailable";
  if (reply.state === "saved") return "created";
  if (reply.state === "known" || reply.state === "full") return reply.state;
  return "unavailable";
};

export interface PollerOptions {
  /** The folder of config.json. */
  readonly dir: string;
  readonly saveDraft: (command: ReplyDraftCommand) => Promise<ComputerOutcome>;
  /** ADR-104. Without it every allowed chat is in Drafts mode. */
  readonly threadApi?: ThreadApi;
  /** Tests only. */
  readonly chatTuning?: Partial<ChatTuning>;
  /** Tests only. */
  readonly baseUrl?: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly pollTimeoutSec?: number;
  readonly failureLimitMs?: number;
  /** One fixed line per event. No content, no token. */
  readonly log?: (line: string) => void;
}

export interface PollerStatus {
  readonly state: TelegramState;
  readonly message: string | null;
  readonly botUsername: string | null;
  readonly allowedChats: ReadonlyArray<TelegramChatEntry>;
  readonly pending: ReadonlyArray<TelegramChatEntry>;
}

export interface PollerCounters {
  dropped: number;
  rateLimited: number;
  created: number;
  known: number;
  full: number;
  invalid: number;
  unavailable: number;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

export const createTelegramPoller = (options: PollerOptions) => {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const log = options.log ?? (() => undefined);
  const baseUrl = options.baseUrl ?? TELEGRAM_DEFAULT_BASE_URL;
  const pollTimeoutSec = options.pollTimeoutSec ?? POLL_TIMEOUT_SEC;
  const failureLimitMs = options.failureLimitMs ?? FAILURE_LIMIT_MS;

  let state: TelegramState = "stopped";
  let message: string | null = null;
  let botUsername: string | null = null;
  // ADR-105. The `retry_after` of the last failed handshake. The supervisor waits at least this long.
  let retryAfterSec: number | null = null;
  let allowed: ReadonlyArray<AllowedChat> = readAllowList(options.dir);
  let chatSettings: TelegramChatSettings = readChatSettings(options.dir);
  let chat: TelegramChat | null = null;
  let pending: ReadonlyArray<AllowedChat> = [];
  let controller: AbortController | null = null;
  let workflowSender: { readonly client: TelegramClient; readonly token: string; readonly signal: AbortSignal } | null = null;
  let loop: Promise<void> = Promise.resolve();
  let offset: number | undefined;
  const draftTimes: number[] = [];
  const lastAck = new Map<string, number>();
  const inflight = new Set<Promise<void>>();
  const counters: PollerCounters = { dropped: 0, rateLimited: 0, created: 0, known: 0, full: 0, invalid: 0, unavailable: 0 };

  const setState = (next: TelegramState, text: string | null) => {
    state = next;
    message = text;
    log(`telegram inbox: ${next}`);
  };

  const status = (): PollerStatus => ({
    state,
    message,
    botUsername,
    allowedChats: allowed.map((c) => ({ chatId: c.chatId, label: c.label })),
    pending: pending.map((c) => ({ chatId: c.chatId, label: c.label })),
  });

  const addPending = (chatId: string, label: string) => {
    const others = pending.filter((entry) => entry.chatId !== chatId);
    pending = [...others, { chatId, label }].slice(-PENDING_MAX);
  };

  const takeDraftSlot = (): boolean => {
    const t = now();
    while (draftTimes.length > 0 && t - draftTimes[0]! >= MINUTE_MS) draftTimes.shift();
    if (draftTimes.length >= DRAFTS_PER_MINUTE) return false;
    draftTimes.push(t);
    return true;
  };

  // The acknowledgement never blocks the poll. A refusal or a rate limit skips it.
  const acknowledge = (client: TelegramClient, chatId: string, signal: AbortSignal) => {
    const t = now();
    const last = lastAck.get(chatId);
    if (last !== undefined && t - last < ACK_GAP_MS) return;
    lastAck.set(chatId, t);
    const task = client
      .call("sendMessage", { chat_id: chatId, text: ACK_TEXT }, { timeoutMs: SHORT_CALL_MS, signal })
      .then(() => undefined)
      .finally(() => inflight.delete(task));
    inflight.add(task);
  };

  const track = (task: Promise<void>) => {
    const tracked = task.catch(() => undefined).finally(() => inflight.delete(tracked));
    inflight.add(tracked);
  };

  const handleUpdate = async (client: TelegramClient, update: unknown, signal: AbortSignal) => {
    const callback = parseCallback(update);
    if (callback !== null) {
      // A button press. Only the chat mode makes buttons, and only an allowed chat can use one.
      const id = updateIdOf(update);
      if (chat === null || id === null) return;
      await chat.onCallback(callback, id);
      return;
    }
    const parsed = parseMessage(update);
    if (parsed === null) {
      counters.dropped += 1;
      return;
    }
    if (!allowed.some((chat) => chat.chatId === parsed.chatId)) {
      addPending(parsed.chatId, parsed.senderName);
      return;
    }
    const updateId = updateIdOf(update);
    if (chat !== null && chatSettings.mode === "chat" && updateId !== null) {
      await chat.onMessage(parsed, updateId);
      return;
    }
    if (parsed.text === "") {
      counters.dropped += 1;
      return;
    }
    if (!takeDraftSlot()) {
      counters.rateLimited += 1;
      return;
    }
    const command = toReplyDraftCommand({
      channel: "telegram",
      from: Array.from(parsed.originName ?? parsed.senderName).slice(0, FROM_MAX).join(""),
      message: parsed.text,
      text: DRAFT_PLACEHOLDER,
      sourceRef: `tg:${parsed.chatId}:${parsed.messageId}`,
    });
    if ("ok" in command) {
      counters.dropped += 1;
      return;
    }
    const outcome = await options.saveDraft(command).then(draftOutcomeOf, () => "unavailable" as const);
    counters[outcome] += 1;
    if (outcome === "created") acknowledge(client, parsed.chatId, signal);
  };

  const poll = async (client: TelegramClient, signal: AbortSignal) => {
    let backoff = BACKOFF_START_MS;
    let failingSince: number | null = null;
    while (!signal.aborted) {
      const result = await client.call(
        "getUpdates",
        {
          ...(offset === undefined ? {} : { offset }),
          limit: 100,
          timeout: pollTimeoutSec,
          allowed_updates: ["message", "callback_query"],
        },
        { timeoutMs: pollTimeoutSec * 1_000 + POLL_CALL_MARGIN_MS, signal },
      );
      if (signal.aborted) return;
      if (result.ok) {
        backoff = BACKOFF_START_MS;
        failingSince = null;
        const updates = Array.isArray(result.result) ? (result.result as ReadonlyArray<unknown>) : [];
        for (const update of updates) {
          // The offset moves for every update, also for an ignored one.
          const id = updateIdOf(update);
          if (id !== null) offset = id + 1;
          await handleUpdate(client, update, signal).catch(() => {
            counters.dropped += 1;
          });
        }
        continue;
      }
      if (result.reason === "unauthorized") return setState("error", TOKEN_REJECTED);
      const t = now();
      failingSince ??= t;
      if (t - failingSince >= failureLimitMs) return setState("error", GAVE_UP);
      const wait = result.retryAfterSec !== null ? result.retryAfterSec * 1_000 : backoff;
      backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
      await sleep(wait, signal);
    }
  };

  /** The handshake runs here. The poll runs in the background until `stop`. */
  const start = async (token: string): Promise<void> => {
    if (state === "starting" || state === "running") return;
    const own = new AbortController();
    controller = own;
    botUsername = null;
    retryAfterSec = null;
    offset = undefined;
    setState("starting", null);
    const client = createTelegramClient(token, baseUrl);
    const me = await client.call("getMe", {}, { timeoutMs: SHORT_CALL_MS, signal: own.signal });
    if (own.signal.aborted) return;
    if (!me.ok) {
      retryAfterSec = me.retryAfterSec;
      log(`telegram inbox: getMe failed (${me.reason}${me.status === null ? "" : ` ${me.status}`}${me.code === null ? "" : ` ${me.code}`})`);
      return setState("error", failureText(me));
    }
    const username = (me.result as { username?: unknown } | null)?.username;
    botUsername = typeof username === "string" ? cleanName(username) : null;
    const hook = await client.call("deleteWebhook", {}, { timeoutMs: SHORT_CALL_MS, signal: own.signal });
    if (own.signal.aborted) return;
    if (!hook.ok) {
      retryAfterSec = hook.retryAfterSec;
      log(`telegram inbox: deleteWebhook failed (${hook.reason}${hook.status === null ? "" : ` ${hook.status}`}${hook.code === null ? "" : ` ${hook.code}`})`);
      return setState("error", failureText(hook));
    }
    chat =
      options.threadApi === undefined
        ? null
        : createTelegramChat({
            dir: options.dir,
            api: options.threadApi,
            client,
            signal: own.signal,
            token,
            now,
            settings: () => chatSettings,
            isAllowed: (chatId) => allowed.some((entry) => entry.chatId === chatId),
            track,
            log: (line) => log(redactSecrets(line, token)),
            ...(options.chatTuning === undefined ? {} : { tuning: options.chatTuning }),
            sleep,
          });
    if (chat !== null) await chat.registerCommands();
    if (own.signal.aborted) return;
    setState("running", null);
    workflowSender = { client, token, signal: own.signal };
    loop = poll(client, own.signal).catch((cause: unknown) => {
      // An unexpected failure: a fixed text, never the cause.
      log(redactSecrets(`telegram inbox: the poll failed (${cause instanceof Error ? cause.name : "error"})`, token));
      setState("error", UNREACHABLE);
    });
  };

  const stop = async (): Promise<void> => {
    workflowSender = null;
    controller?.abort();
    controller = null;
    await loop;
    await Promise.allSettled([...inflight]);
    chat = null;
    if (state !== "stopped") {
      botUsername = null;
      setState("stopped", null);
    }
  };

  const persist = (next: ReadonlyArray<AllowedChat>) => {
    writeAllowList(options.dir, next);
    allowed = next;
  };

  /** A chat in `pending` gives its label. Otherwise the id is all there is. */
  const allowChat = (chatId: string): string | null => {
    if (allowed.some((chat) => chat.chatId === chatId)) return null;
    if (chatId.startsWith("-")) return PRIVATE_ONLY;
    if (allowed.length >= ALLOWED_CHATS_MAX) return TOO_MANY_CHATS;
    const label = pending.find((entry) => entry.chatId === chatId)?.label ?? `Chat ${chatId}`;
    persist([...allowed, { chatId, label }]);
    pending = pending.filter((entry) => entry.chatId !== chatId);
    return null;
  };

  return {
    status,
    retryAfterSec: (): number | null => retryAfterSec,
    start,
    stop,
    sendWorkflowNotice: async (row: { readonly chatId: string; readonly link: string; readonly body: string }) => {
      const sender = workflowSender;
      if (!sender || state !== "running") return "Start the Telegram bot and retry delivery.";
      if (!allowed.some((entry) => entry.chatId === row.chatId)) return "This Telegram chat is no longer allowed.";
      const result = await sender.client.call("sendMessage", {
        chat_id: row.chatId,
        text: redactSecrets(row.body, sender.token),
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [[{ text: "Open in Orbit", url: row.link }]] },
      }, { timeoutMs: SHORT_CALL_MS, signal: sender.signal });
      return result.ok ? null : result.reason === "rate_limited" ? "Telegram is rate limiting delivery. Retry later."
        : "Telegram could not confirm delivery. Check the destination before retrying.";
    },
    allowChat,
    removeChat: (chatId: string) => persist(allowed.filter((chat) => chat.chatId !== chatId)),
    ignorePending: (chatId: string) => {
      pending = pending.filter((entry) => entry.chatId !== chatId);
    },
    chatSettings: (): TelegramChatSettings => chatSettings,
    setChatSettings: (next: TelegramChatSettings) => {
      writeChatSettings(options.dir, next);
      chatSettings = next;
    },
    counters: (): Readonly<PollerCounters> => ({ ...counters }),
    /** Tests: wait for the acknowledgements in flight. */
    settled: () => Promise.allSettled([...inflight]).then(() => undefined),
  };
};

export type TelegramPoller = ReturnType<typeof createTelegramPoller>;
