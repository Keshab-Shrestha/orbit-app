// @effect-diagnostics globalTimers:off globalDate:off - one typing timer for each running turn, and the local date of a message (ADR-104).
import { telegramThreadId, type TelegramModelRef, type TelegramPower } from "@orbit/contracts";

import {
  APPROVED_TEXT,
  BUSY_TEXT,
  chunkText,
  COMMANDS,
  DENIED_TEXT,
  DONE_TEXT,
  EXPIRED_TEXT,
  failureReply,
  HELP_TEXT,
  LOST_TEXT,
  MODEL_GONE_TEXT,
  NEW_THREAD_TEXT,
  NOTHING_RUNNING_TEXT,
  ONLY_TEXT,
  PICK_MODEL_TEXT,
  PROJECT_GONE_TEXT,
  START_FAILED_TEXT,
  STILL_RUNNING_TEXT,
  STOPPED_TEXT,
  STOPPING_TEXT,
} from "./chatText.ts";
import { redactSecrets } from "./redact.ts";
import { type ChatEntry, readChats, writeChats } from "./TelegramChatStore.ts";
import type { TelegramChatSettings } from "./TelegramChatSettings.ts";
import type { TelegramClient } from "./TelegramClient.ts";
import type { ParsedCallback, ParsedMessage } from "./TelegramUpdates.ts";
import type { ThreadApi, TurnView } from "./ThreadApi.ts";

// ADR-104. An allowed Telegram chat is a chat with an Orbit agent. One Orbit thread for each chat and each local day, `/new` for a fresh one.
// Deterministic code decides: the allow-list, the one running turn, the ids. The agent only gets the text of the message.
// No message text goes to a log or an error. Every text that goes out passes `redactSecrets`.

export interface ChatTuning {
  /** The pause between two `typing` signals. */
  readonly typingMs: number;
  /** One wait of `watch`. */
  readonly waitMs: number;
  /** The run time after which the chat gets one "still running" note. */
  readonly longMs: number;
  /** The pause after a failed read of the turn. */
  readonly errorWaitMs: number;
}

export const DEFAULT_CHAT_TUNING: ChatTuning = {
  typingMs: 4_000,
  waitMs: 15_000,
  longMs: 30 * 60_000,
  errorWaitMs: 3_000,
};

export interface ChatOptions {
  readonly dir: string;
  readonly api: ThreadApi;
  readonly client: TelegramClient;
  readonly signal: AbortSignal;
  readonly token: string;
  readonly now: () => number;
  readonly settings: () => TelegramChatSettings;
  readonly isAllowed: (chatId: string) => boolean;
  /** Keeps a background task in the set that `stop` waits for. */
  readonly track: (task: Promise<void>) => void;
  readonly log: (line: string) => void;
  readonly tuning?: Partial<ChatTuning>;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const SHORT_CALL_MS = 10_000;
const NOTE_GAP_MS = 1_000;
const SEEN_MAX = 200;
const LAST_NOTE_MAX = 200;
export const APPROVALS_MAX = 64;
const WATCH_FAILURES_MAX = 3;
const UNKNOWN_MAX = 10;
const APPROVAL_TEXT_MAX = 1_000;
const CALLBACK = /^([ad]):(\d{1,9})$/u;
const COMMAND = /^\/([A-Za-z]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/u;
const KNOWN_COMMANDS = new Set(["start", ...COMMANDS.map(({ command }) => command)]);

const pad = (value: number) => String(value).padStart(2, "0");
/** The local date of a time, as yyyy-mm-dd. */
export const dayOf = (ms: number): string => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export const threadIdFor = telegramThreadId;

export const signatureOf = (power: TelegramPower, projectId: string | null, model: TelegramModelRef | null): string =>
  `${power}|${projectId ?? ""}|${model === null ? "default" : `${model.instanceId}/${model.model}`}`;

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

interface Running {
  readonly projectId: string | null;
  readonly threadId: string;
}

interface ApprovalKey {
  readonly chatId: string;
  readonly threadId: string;
  readonly requestId: string;
}

export const createTelegramChat = (options: ChatOptions) => {
  const { api, client, signal, now } = options;
  const tuning: ChatTuning = { ...DEFAULT_CHAT_TUNING, ...options.tuning };
  const sleep = options.sleep ?? defaultSleep;
  const chats = new Map<string, ChatEntry>(readChats(options.dir));
  const running = new Map<string, Running>();
  const outbox = new Map<string, Promise<void>>();
  const lastNote = new Map<string, number>();
  const approvals = new Map<number, ApprovalKey>();
  const seen = new Set<string>();
  let approvalCounter = 0;

  const save = () => writeChats(options.dir, chats);
  const patch = (chatId: string, change: Partial<ChatEntry>, base?: ChatEntry) => {
    const current = chats.get(chatId) ?? base;
    if (current === undefined) return;
    chats.set(chatId, { ...current, ...change });
    save();
  };

  const call = (method: "sendMessage" | "sendChatAction" | "answerCallbackQuery", params: Record<string, unknown>) =>
    client.call(method, params, { timeoutMs: SHORT_CALL_MS, signal }).then(() => undefined);

  /** One send queue for each chat keeps the order. Nothing here blocks the poll. */
  const say = (chatId: string, text: string, extra: Record<string, unknown> = {}): void => {
    const body = redactSecrets(text, options.token);
    const parts = extra.reply_markup === undefined ? chunkText(body) : [body];
    const previous = outbox.get(chatId) ?? Promise.resolve();
    const next = previous
      .then(async () => {
        for (const [index, part] of parts.entries()) {
          if (signal.aborted) return;
          await call("sendMessage", { chat_id: chatId, text: part, ...(index === 0 ? extra : {}) });
        }
      })
      .catch((cause) => {
        options.log(`telegram chat: send failed (${cause instanceof Error ? cause.name : "error"})`);
      })
      .finally(() => {
        if (outbox.get(chatId) === next) outbox.delete(chatId);
      });
    outbox.set(chatId, next);
    options.track(next);
  };

  const note = (chatId: string, text: string) => {
    const t = now();
    const last = lastNote.get(chatId);
    if (last !== undefined && t - last < NOTE_GAP_MS) return;
    lastNote.delete(chatId);
    lastNote.set(chatId, t);
    if (lastNote.size > LAST_NOTE_MAX) lastNote.delete(lastNote.keys().next().value as string);
    say(chatId, text);
  };

  const remember = (chatId: string, updateId: number): boolean => {
    const key = `${chatId}:${updateId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
    const entry = chats.get(chatId);
    return entry === undefined || updateId > entry.lastUpdateId;
  };

  const markHandled = (chatId: string, updateId: number, change: Partial<ChatEntry> = {}) => {
    const entry = chats.get(chatId);
    if (entry === undefined) {
      chats.set(chatId, {
        day: dayOf(now()),
        n: 0,
        threadId: null,
        projectId: null,
        signature: "",
        lastUpdateId: updateId,
        ...change,
      });
    } else {
      chats.set(chatId, { ...entry, ...change, lastUpdateId: Math.max(entry.lastUpdateId, updateId) });
    }
    save();
  };

  const powerWords = (power: TelegramPower) => (power === "full-access" ? "Full access" : "Ask in Telegram");

  const statusText = async (chatId: string): Promise<string> => {
    const settings = options.settings();
    const project = settings.projectId === null ? "Scratch folder" : ((await api.resolveProject(settings.projectId))?.name ?? "missing");
    const model = chats.get(chatId)?.modelSelection ?? settings.modelSelection ?? (await api.defaultModel());
    return [
      `Project: ${project}`,
      `Model: ${model?.model ?? "none"}`,
      ...(model ? [`Provider: ${model.instanceId}`] : []),
      `Power: ${powerWords(settings.power)}`,
      `Running: ${running.has(chatId) ? "yes" : "no"}`,
    ].join("\n");
  };

  const sendApproval = (chatId: string, threadId: string, ask: { requestId: string; prompt: string }) => {
    approvalCounter += 1;
    const n = approvalCounter;
    approvals.set(n, { chatId, threadId, requestId: ask.requestId });
    if (approvals.size > APPROVALS_MAX) approvals.delete(approvals.keys().next().value as number);
    const prompt = Array.from(ask.prompt.trim() || "The agent asks for permission.").slice(0, APPROVAL_TEXT_MAX).join("");
    say(chatId, `Approval needed: ${prompt}`, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Approve", callback_data: `a:${n}` },
            { text: "Deny", callback_data: `d:${n}` },
          ],
        ],
      },
    });
  };

  const finalReply = (chatId: string, view: TurnView) => {
    switch (view.state) {
      case "completed":
        say(chatId, view.text !== null && view.text.trim() !== "" ? view.text : DONE_TEXT);
        return;
      case "failed":
        say(chatId, failureReply(view.failure === null ? null : redactSecrets(view.failure, options.token)));
        return;
      case "interrupted":
        say(chatId, STOPPED_TEXT);
        return;
      default:
        return;
    }
  };

  /** Watches one turn until it ends. Approvals go out once each. */
  const follow = async (chatId: string, ref: { projectId: string; threadId: string; messageId: string }) => {
    const startedAt = now();
    const offered = new Set<string>();
    let warned = false;
    let failures = 0;
    let unknowns = 0;
    while (!signal.aborted) {
      const view = await api.watch({ ...ref, timeoutMs: tuning.waitMs }, signal).catch(() => null);
      if (signal.aborted) return;
      if (view === null) {
        failures += 1;
        if (failures >= WATCH_FAILURES_MAX) return say(chatId, LOST_TEXT);
        await sleep(tuning.errorWaitMs, signal);
        continue;
      }
      failures = 0;
      for (const ask of view.approvals) {
        if (offered.has(ask.requestId)) continue;
        offered.add(ask.requestId);
        sendApproval(chatId, ref.threadId, ask);
      }
      if (view.state === "unknown") {
        unknowns += 1;
        if (unknowns >= UNKNOWN_MAX) return say(chatId, LOST_TEXT);
        continue;
      }
      if (view.state !== "running") return finalReply(chatId, view);
      if (!warned && now() - startedAt >= tuning.longMs) {
        warned = true;
        say(chatId, STILL_RUNNING_TEXT);
      }
    }
  };

  interface Plan {
    readonly chatId: string;
    readonly updateId: number;
    readonly text: string;
    readonly base: ChatEntry;
    readonly launch: boolean;
    readonly settings: TelegramChatSettings;
  }

  /** Fields of the plan that go into the file with the first success of a new thread. */
  const threadFields = (plan: Plan, threadId: string | null, projectId: string | null): Partial<ChatEntry> => ({
    day: plan.base.day,
    n: plan.base.n,
    signature: plan.base.signature,
    threadId,
    projectId,
  });

  const refuse = (plan: Plan, text: string) => {
    markHandled(plan.chatId, plan.updateId, plan.launch ? threadFields(plan, null, null) : {});
    say(plan.chatId, text);
  };

  /** The project and the model of a new thread, or the fixed text of the refusal. */
  const target = async (plan: Plan): Promise<{ projectId: string; model: TelegramModelRef } | string> => {
    const project = await api.resolveProject(plan.settings.projectId);
    if (project === null) return PROJECT_GONE_TEXT;
    const model = plan.settings.modelSelection ?? (await api.defaultModel());
    if (model === null) return PICK_MODEL_TEXT;
    if (plan.settings.modelSelection !== null && !(await api.checkModel(model))) return MODEL_GONE_TEXT;
    return { projectId: project.projectId, model };
  };

  const turn = async (plan: Plan) => {
    const { chatId, updateId } = plan;
    const typing = setInterval(() => void call("sendChatAction", { chat_id: chatId, action: "typing" }), tuning.typingMs);
    void call("sendChatAction", { chat_id: chatId, action: "typing" });
    try {
      const chosen = plan.launch ? await target(plan) : null;
      if (typeof chosen === "string") return refuse(plan, chosen);
      const projectId = chosen?.projectId ?? plan.base.projectId;
      if (projectId === null) return refuse(plan, START_FAILED_TEXT);
      const threadId = plan.base.threadId ?? threadIdFor(chatId, plan.base.day, plan.base.n);
      const messageId = `tg-msg:${chatId}:${updateId}`;
      running.set(chatId, { projectId, threadId });
      const started = await api
        .begin(
          {
            kind: plan.launch ? "launch" : "send",
            projectId,
            threadId,
            commandId: `tg:${chatId}:${updateId}`,
            messageId,
            title: `Telegram ${plan.base.day}`,
            text: plan.text,
            modelSelection: chosen?.model ?? null,
            runtimeMode: plan.settings.power,
          },
          signal,
        )
        .catch(() => false);
      if (signal.aborted) return;
      if (!started) {
        // A thread that did not start is skipped: the next try uses the next number.
        markHandled(chatId, updateId, plan.launch ? { ...threadFields(plan, null, null), n: plan.base.n + 1 } : {});
        return say(chatId, START_FAILED_TEXT);
      }
      markHandled(chatId, updateId, plan.launch ? threadFields(plan, threadId, projectId) : {});
      await follow(chatId, { projectId, threadId, messageId });
    } catch (cause) {
      options.log(`telegram chat: a turn failed (${cause instanceof Error ? cause.name : "error"})`);
      say(chatId, START_FAILED_TEXT);
    } finally {
      clearInterval(typing);
      running.delete(chatId);
    }
  };

  const modelCommand = async (chatId: string, command: "model" | "provider", argument: string) => {
    if (argument.toLowerCase() === "default") {
      patch(chatId, { modelSelection: null });
      return say(chatId, "Restored the Telegram default for this chat.");
    }

    const current = chats.get(chatId)?.modelSelection ?? options.settings().modelSelection ?? (await api.defaultModel());
    const providers = await api.listProviders();
    if (providers.length === 0) return say(chatId, "No enabled providers report models yet.");
    const currentProvider = providers.find((provider) => provider.instanceId === current?.instanceId);
    const currentLine = current ? `Selected: ${current.instanceId}/${current.model}\n\n` : "";

    if (command === "provider") {
      if (!argument) {
        return say(chatId, currentLine + providers.map(({ instanceId, name }) =>
          instanceId === name ? instanceId : `${instanceId} · ${name}`,
        ).join("\n") + "\n\nUse /provider <id> to switch.");
      }
      const provider = providers.find(({ instanceId }) => instanceId === argument);
      if (!provider) return say(chatId, "Provider unavailable. Use /provider to see available IDs.");
      const model = provider.models.find(({ slug }) => provider === currentProvider && slug === current?.model)
        ?? provider.models.find(({ isDefault }) => isDefault)
        ?? provider.models.find(({ isLegacy }) => !isLegacy)
        ?? provider.models[0]!;
      patch(chatId, { modelSelection: { instanceId: provider.instanceId, model: model.slug } });
      return say(chatId, `Next message will use ${provider.instanceId}/${model.slug}.`);
    }

    if (!argument) {
      const list = currentProvider ? [currentProvider] : providers;
      return say(chatId, currentLine + list.map(({ instanceId, models }) =>
        `${instanceId}:\n${models.map(({ slug }) => slug).join("\n")}`,
      ).join("\n\n") + "\n\nUse /model <model> or /model <provider>/<model> to switch.");
    }
    const explicitProvider = providers.find(({ instanceId }) => argument.startsWith(`${instanceId}/`));
    const slug = explicitProvider ? argument.slice(explicitProvider.instanceId.length + 1) : argument;
    const matches = (explicitProvider ? [explicitProvider] : providers)
      .filter(({ models }) => models.some((model) => model.slug === slug));
    const provider = matches.find((match) => match === currentProvider) ??
      (matches.length === 1 ? matches[0] : undefined);
    if (!provider) {
      return say(chatId, matches.length > 1
        ? "More than one provider offers that model. Use /model <provider>/<model>."
        : "Model unavailable. Use /model to see available models.");
    }
    patch(chatId, { modelSelection: { instanceId: provider.instanceId, model: slug } });
    return say(chatId, `Next message will use ${provider.instanceId}/${slug}.`);
  };

  const usageText = async (chatId: string): Promise<string> => {
    const entry = chats.get(chatId);
    if (!entry?.threadId || !entry.projectId) return "No usage recorded for this Telegram thread yet.";
    const usage = await api.latestUsage(entry.projectId, entry.threadId);
    if (!usage) return "No usage recorded for this Telegram thread yet.";
    return [
      "Latest recorded usage for this Telegram thread",
      ...(usage.inputTokens === undefined ? [] : [`Input tokens: ${usage.inputTokens.toLocaleString()}`]),
      ...(usage.outputTokens === undefined ? [] : [`Output tokens: ${usage.outputTokens.toLocaleString()}`]),
      ...(usage.maxTokens == null
        ? [`Reported tokens: ${usage.usedTokens.toLocaleString()}`]
        : [`Context: ${usage.usedTokens.toLocaleString()} / ${usage.maxTokens.toLocaleString()} tokens`]),
    ].join("\n");
  };

  const runCommand = async (chatId: string, command: string, argument: string): Promise<void> => {
    switch (command) {
      case "start":
      case "help":
        return say(chatId, HELP_TEXT);
      case "model":
      case "provider":
        return modelCommand(chatId, command, argument);
      case "usage":
        return say(chatId, await usageText(chatId));
      case "new": {
        const entry = chats.get(chatId);
        if (entry !== undefined && entry.threadId !== null) patch(chatId, { threadId: null, n: entry.n + 1 });
        return say(chatId, NEW_THREAD_TEXT);
      }
      case "stop": {
        const active = running.get(chatId);
        if (active === undefined || active.projectId === null) return say(chatId, NOTHING_RUNNING_TEXT);
        const requested = await api
          .interrupt({ projectId: active.projectId, threadId: active.threadId, commandId: `tg-stop:${chatId}:${now()}` })
          .catch(() => false);
        return say(chatId, requested ? STOPPING_TEXT : NOTHING_RUNNING_TEXT);
      }
      default:
        return say(chatId, await statusText(chatId));
    }
  };

  /** A text from an allowed chat. The caller checked the allow-list and the mode. */
  const onMessage = async (parsed: ParsedMessage, updateId: number): Promise<void> => {
    const chatId = parsed.chatId;
    if (!parsed.isText) return note(chatId, ONLY_TEXT);
    if (!remember(chatId, updateId)) return;
    const match = COMMAND.exec(parsed.text);
    const command = match?.[1]?.toLowerCase();
    const argument = match?.[2]?.trim() ?? "";
    if (command !== undefined && KNOWN_COMMANDS.has(command) &&
      (!argument || command === "model" || command === "provider" || command === "usage")) {
      markHandled(chatId, updateId);
      return runCommand(chatId, command, argument).catch(() => {
        say(chatId, "Orbit could not complete that command. Try again.");
      });
    }
    if (running.has(chatId)) {
      markHandled(chatId, updateId);
      return say(chatId, BUSY_TEXT);
    }
    const entry = chats.get(chatId);
    const settings = options.settings();
    const threadSettings = { ...settings, modelSelection: entry?.modelSelection ?? settings.modelSelection };
    const today = dayOf(now());
    const signature = signatureOf(threadSettings.power, threadSettings.projectId, threadSettings.modelSelection);
    const fresh = entry === undefined || entry.day !== today || entry.threadId === null || entry.signature !== signature;
    const base: ChatEntry = fresh
      ? {
          day: today,
          n: entry === undefined || entry.day !== today ? 0 : entry.threadId === null ? entry.n : entry.n + 1,
          threadId: null,
          projectId: null,
          signature,
          lastUpdateId: entry?.lastUpdateId ?? -1,
        }
      : entry;
    // The turn is "running" from here, so a second message is refused before any async step.
    running.set(chatId, { projectId: base.projectId, threadId: base.threadId ?? threadIdFor(chatId, base.day, base.n) });
    options.track(turn({ chatId, updateId, text: parsed.text, base, launch: fresh, settings: threadSettings }));
  };

  const onCallback = async (cb: ParsedCallback, updateId: number): Promise<void> => {
    const answer = (text: string) =>
      call("answerCallbackQuery", { callback_query_id: cb.callbackId, text }).catch(() => undefined);
    const match = CALLBACK.exec(cb.data);
    const key = match === null ? undefined : approvals.get(Number(match[2]));
    if (match === null || key === undefined || key.chatId !== cb.chatId || !options.isAllowed(cb.chatId)) {
      return answer(EXPIRED_TEXT);
    }
    // One use for each key, also when the answer fails.
    approvals.delete(Number(match[2]));
    const approve = match[1] === "a";
    const done = await options.api
      .respond({ threadId: key.threadId, requestId: key.requestId, commandId: `tg-cb:${cb.chatId}:${updateId}`, approve })
      .catch(() => false);
    return answer(done ? (approve ? APPROVED_TEXT : DENIED_TEXT) : EXPIRED_TEXT);
  };

  const registerCommands = async () => {
    const result = await client.call("setMyCommands", { commands: COMMANDS }, { timeoutMs: SHORT_CALL_MS, signal });
    if (!result.ok) options.log(`telegram chat: setMyCommands failed (${result.reason})`);
  };

  return { onMessage, onCallback, registerCommands, entry: (chatId: string) => chats.get(chatId) };
};

export type TelegramChat = ReturnType<typeof createTelegramChat>;
