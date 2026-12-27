// ADR-103. Pure reading of one Telegram update. A drop is silent: nothing here logs content.

export interface ParsedMessage {
  /** Digits as text, so an id above 2^53 stays exact. */
  readonly chatId: string;
  readonly messageId: string;
  /** The display name of the sender. Never a message. */
  readonly senderName: string;
  /** The name of the forward origin, or null when the message is not forwarded. */
  readonly originName: string | null;
  /** The text, or the caption. Empty when there is none. */
  readonly text: string;
  /** True when the message has a text of its own. A photo with a caption is not text (ADR-104). */
  readonly isText: boolean;
}

export interface ParsedCallback {
  readonly callbackId: string;
  readonly chatId: string;
  readonly data: string;
}

const NAME_MAX = 120;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/gu;

const obj = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const idText = (value: unknown): string | null => {
  if (typeof value === "string") return /^-?\d{1,20}$/u.test(value) ? value : null;
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
};

/** A name with no control characters, cut to 120 characters (code points). */
export const cleanName = (name: string): string =>
  Array.from(name.replace(CONTROL, " ").trim()).slice(0, NAME_MAX).join("");

const userName = (user: Record<string, unknown> | null): string => {
  if (user === null) return "";
  const full = `${str(user.first_name)} ${str(user.last_name)}`.trim();
  return full !== "" ? full : str(user.username);
};

const originOf = (origin: Record<string, unknown> | null): string | null => {
  if (origin === null) return null;
  switch (origin.type) {
    case "user":
      return userName(obj(origin.sender_user)) || "Telegram user";
    case "hidden_user":
      return str(origin.sender_user_name) || "Hidden user";
    case "chat":
      return str(obj(origin.sender_chat)?.title) || str(origin.author_signature) || "Telegram chat";
    case "channel":
      return str(obj(origin.chat)?.title) || "Telegram channel";
    default:
      return "Telegram";
  }
};

/** The update id, or null when it is not a safe integer. */
export const updateIdOf = (update: unknown): number | null => {
  const id = obj(update)?.update_id;
  return typeof id === "number" && Number.isSafeInteger(id) ? id : null;
};

/** The message of a `message` update from a private chat. Anything else gives null. */
export const parseMessage = (update: unknown): ParsedMessage | null => {
  const message = obj(obj(update)?.message);
  const chat = obj(message?.chat);
  if (message === null || chat === null || chat.type !== "private") return null;
  const chatId = idText(chat.id);
  const messageId = idText(message.message_id);
  if (chatId === null || messageId === null) return null;
  const sender = cleanName(userName(obj(message.from)) || userName(chat)) || "Telegram user";
  const origin = originOf(obj(message.forward_origin));
  return {
    chatId,
    messageId,
    senderName: sender,
    originName: origin === null ? null : cleanName(origin) || "Telegram",
    text: (str(message.text) || str(message.caption)).trim(),
    isText: str(message.text).trim() !== "",
  };
};

/** A button press in a private chat (ADR-104). Anything else gives null. */
export const parseCallback = (update: unknown): ParsedCallback | null => {
  const query = obj(obj(update)?.callback_query);
  if (query === null) return null;
  const chat = obj(obj(query.message)?.chat);
  const callbackId = str(query.id);
  const chatId = chat !== null && chat.type === "private" ? idText(chat.id) : null;
  if (callbackId === "" || chatId === null) return null;
  return { callbackId, chatId, data: str(query.data).slice(0, 64) };
};
