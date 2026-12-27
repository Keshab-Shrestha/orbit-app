// ADR-103. The bot token is in the URL path of every Telegram call. Every text that can reach a status, a log or an error goes through this.

const BOT_TOKEN_IN_TEXT = /bot\d+:[A-Za-z0-9_-]+/giu;
const BARE_TOKEN = /\d{6,12}:[A-Za-z0-9_-]{30,50}/gu;
const MARK = "[token]";

/** The text with the known token, any `bot<digits>:<chars>` and any bare token shape removed. */
export const redactSecrets = (text: string, token?: string): string => {
  const known = token !== undefined && token.length > 0 ? text.split(token).join(MARK) : text;
  return known.replace(BOT_TOKEN_IN_TEXT, MARK).replace(BARE_TOKEN, MARK);
};
