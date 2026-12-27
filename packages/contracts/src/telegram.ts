import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";

/**
 * ADR-103. The Telegram bot inbox. The owner makes a bot and pastes its token. The bot sees only
 * what is sent or forwarded to it. The status never holds the token, and the token goes in and never comes back.
 */
export const TelegramState = Schema.Literals(["stopped", "starting", "running", "error"]);
export type TelegramState = typeof TelegramState.Type;

/** A Telegram chat id as digits. It is a string because an id can be above 2^53. */
export const TelegramChatId = Schema.String.check(Schema.isPattern(/^-?\d{1,20}$/u));
export type TelegramChatId = typeof TelegramChatId.Type;

export const TelegramChatEntry = Schema.Struct({
  chatId: TelegramChatId,
  /** A display name only. Never a message. */
  label: Schema.String,
});
export type TelegramChatEntry = typeof TelegramChatEntry.Type;

export const TELEGRAM_PENDING_MAX = 5;

/** ADR-104. `chat` makes a message from an allowed chat a turn in an Orbit thread. `drafts` is the ADR-103 behavior. */
export const TelegramMode = Schema.Literals(["chat", "drafts"]);
export type TelegramMode = typeof TelegramMode.Type;

/** `full-access` lets the agent use tools without asking. `approval-required` sends each request to the chat as buttons. */
export const TelegramPower = Schema.Literals(["full-access", "approval-required"]);
export type TelegramPower = typeof TelegramPower.Type;

export const TelegramModelRef = Schema.Struct({ instanceId: ProviderInstanceId, model: Schema.String });
export type TelegramModelRef = typeof TelegramModelRef.Type;

export const TelegramWorkflowDestination = Schema.Struct({ chatId: TelegramChatId, reviewOrigin: Schema.String });
export type TelegramWorkflowDestination = typeof TelegramWorkflowDestination.Type;

export const TelegramWorkflowDelivery = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["queued", "sending", "sent", "failed", "cancelled"]),
  error: Schema.NullOr(Schema.String),
  createdAtMs: Schema.Number,
});
export type TelegramWorkflowDelivery = typeof TelegramWorkflowDelivery.Type;

export const TelegramStatus = Schema.Struct({
  state: TelegramState,
  /** A text for the owner: why the state is `error`, or a hint. */
  message: Schema.NullOr(Schema.String),
  hasToken: Schema.Boolean,
  botUsername: Schema.NullOr(Schema.String),
  allowedChats: Schema.Array(TelegramChatEntry),
  workflowDelivery: Schema.optional(Schema.Struct({
    destination: Schema.NullOr(TelegramWorkflowDestination),
    deliveries: Schema.Array(TelegramWorkflowDelivery),
  })),
  /** Unknown senders that wait for the owner. At most 5. Id and name only. */
  pending: Schema.Array(TelegramChatEntry),
  mode: TelegramMode,
  power: TelegramPower,
  /** Null is the scratch folder. */
  projectId: Schema.NullOr(Schema.String),
  projectLabel: Schema.String,
  /** Null is the default model of the server settings. */
  modelSelection: Schema.NullOr(TelegramModelRef),
  modelLabel: Schema.String,
  /** ADR-105. The owner turned on the start at launch. Off by default. */
  autoStart: Schema.Boolean,
  /** The owner clicked Pause in this run of Orbit. The bot stays off until Start or a new run. */
  pausedThisSession: Schema.Boolean,
  /** Seconds until the next try, when the bot keeps itself up and a start failed. Otherwise null. */
  retryInSec: Schema.NullOr(Schema.Number),
  /** Keep the Mac from idle sleep while the bot runs. */
  keepAwake: Schema.Boolean,
  /** A fixed text when keepAwake is on and the system cannot do it. */
  keepAwakeNote: Schema.NullOr(Schema.String),
  /** ADR-106. The login item of the Mac. `stale` means the Orbit app moved. `unavailable` means Orbit runs from source. */
  openAtLogin: Schema.Literals(["on", "off", "stale", "unavailable"]),
});
export type TelegramStatus = typeof TelegramStatus.Type;

export const TELEGRAM_TOKEN_PATTERN = /^\d{6,12}:[A-Za-z0-9_-]{30,50}$/u;

/** True when the text has the shape of a bot token. Trim it first. */
export const isTelegramTokenShape = (token: string): boolean => TELEGRAM_TOKEN_PATTERN.test(token);

/**
 * The token field is a plain string with no check. A schema error echoes the value, so the sidecar
 * checks the shape and answers with a fixed text.
 */
export const TelegramActionInput = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["clearToken", "start", "stop"]) }),
  Schema.Struct({ action: Schema.Literal("setToken"), token: Schema.String }),
  Schema.Struct({
    action: Schema.Literals(["allowChat", "removeChat", "ignorePending"]),
    chatId: TelegramChatId,
  }),
  Schema.Struct({ action: Schema.Literals(["setAutoStart", "setKeepAwake", "setOpenAtLogin"]), enabled: Schema.Boolean }),
  Schema.Struct({ action: Schema.Literal("setMode"), mode: TelegramMode }),
  Schema.Struct({ action: Schema.Literal("setPower"), power: TelegramPower }),
  Schema.Struct({ action: Schema.Literal("setWorkflowDestination"), destination: Schema.NullOr(TelegramWorkflowDestination) }),
  Schema.Struct({ action: Schema.Literal("retryWorkflowDelivery"), id: Schema.String }),
  /** `instanceId` and `model` are both set, or both null for the server default. */
  Schema.Struct({
    action: Schema.Literal("setTarget"),
    projectId: Schema.NullOr(Schema.String),
    instanceId: Schema.NullOr(ProviderInstanceId),
    model: Schema.NullOr(Schema.String),
  }),
]);
export type TelegramActionInput = typeof TelegramActionInput.Type;

export class TelegramInboxError extends Schema.TaggedError<TelegramInboxError>()("TelegramInboxError", {
  message: Schema.String,
}) {}

/**
 * ADR-105. The id of a thread that a Telegram chat opens: `tg-<chatId>-<yyyymmdd>`, and `-<n>` for each later thread of the day.
 * This is the only place that holds the prefix. The sidecar builds the id here, and the Chats list finds the threads here.
 */
const TELEGRAM_THREAD_PREFIX = "tg-";

export const telegramThreadId = (chatId: string, day: string, n: number): string =>
  `${TELEGRAM_THREAD_PREFIX}${chatId}-${day.replaceAll("-", "")}${n === 0 ? "" : `-${n}`}`;

export const isTelegramThread = (threadId: string): boolean => threadId.startsWith(TELEGRAM_THREAD_PREFIX);
