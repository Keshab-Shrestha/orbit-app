// @effect-diagnostics globalFetch:off globalFetchInEffect:off globalJsonInEffect:off - one plain fetch per call with redirects refused, a timeout and a body cap (ADR-103).

// ADR-103. The only code that talks to api.telegram.org. The token is in the URL path, so no URL, request or
// response body leaves this file: a call answers with a fixed shape. Hosts: api.telegram.org only (scripts/outbound-hosts.md).

export const TELEGRAM_DEFAULT_BASE_URL = "https://api.telegram.org";
export const MAX_BODY_BYTES = 1_048_576;

export type TelegramMethod =
  | "getMe"
  | "deleteWebhook"
  | "getUpdates"
  | "sendMessage"
  | "sendChatAction"
  | "setMyCommands"
  | "answerCallbackQuery";

export type TelegramCallResult =
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly reason: "unauthorized" | "rate_limited" | "network" | "timeout" | "http" | "bad_body" | "aborted";
      readonly retryAfterSec: number | null;
      /** The HTTP status for `http`. A number is safe to show. */
      readonly status: number | null;
      /** A system error code such as ENOTFOUND, only when it is plain capital letters and digits. Never text from a cause. */
      readonly code: string | null;
    };

const fail = (
  reason: Extract<TelegramCallResult, { ok: false }>["reason"],
  retryAfterSec: number | null = null,
  extra: { readonly status?: number; readonly code?: string } = {},
): TelegramCallResult => ({ ok: false, reason, retryAfterSec, status: extra.status ?? null, code: extra.code ?? null });

const SAFE_CODE = /^[A-Z0-9_]{3,40}$/u;

/** The error code of a failed fetch, or undefined. The cause text is never used: it can hold the URL. */
const safeCodeOf = (error: unknown): string | undefined => {
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  const code = typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;
  return typeof code === "string" && SAFE_CODE.test(code) ? code : undefined;
};

/** A chat id can pass 2^53. Quote every long `id` so JSON.parse keeps it exact. Escaped text in a string never matches. */
export const quoteBigIds = (raw: string): string =>
  raw.replace(/("id"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/gu, '$1"$2"');

/** The body as text, or null when it is longer than the cap (the stream is cancelled). */
const readCapped = async (response: Response): Promise<string | null> => {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
};

const parseBody = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(quoteBigIds(text));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const retryAfterOf = (body: Record<string, unknown> | null): number | null => {
  const parameters = body?.parameters;
  if (typeof parameters !== "object" || parameters === null) return null;
  const value = (parameters as { retry_after?: unknown }).retry_after;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
};

export interface TelegramClient {
  readonly call: (
    method: TelegramMethod,
    params: Record<string, unknown>,
    options: { readonly timeoutMs: number; readonly signal: AbortSignal },
  ) => Promise<TelegramCallResult>;
}

export const createTelegramClient = (token: string, baseUrl: string = TELEGRAM_DEFAULT_BASE_URL): TelegramClient => ({
  call: async (method, params, options) => {
    try {
      const response = await fetch(`${baseUrl}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(options.timeoutMs), options.signal]),
      });
      const text = await readCapped(response);
      if (text === null) return fail("bad_body");
      const body = parseBody(text);
      if (response.status === 401) return fail("unauthorized");
      if (response.status === 429) return fail("rate_limited", retryAfterOf(body));
      if (!response.ok) return fail("http", null, { status: response.status });
      if (body === null || body.ok !== true) return fail("bad_body");
      return { ok: true, result: body.result };
    } catch (error) {
      // The cause can hold the URL, so only a plain error code and the error name are kept.
      if (options.signal.aborted) return fail("aborted");
      if (error instanceof Error && error.name === "TimeoutError") return fail("timeout");
      const code = safeCodeOf(error);
      return fail("network", null, code === undefined ? {} : { code });
    }
  },
});
