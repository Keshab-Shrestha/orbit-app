import * as Schema from "effect/Schema";

/**
 * ADR-092, reworked by ADR-093. API key providers. The owner connects a provider with its Claude-compatible endpoint
 * and an API key. The key goes in and never comes back: no list entry, status or error holds it.
 */

export const API_KEY_PROVIDER_ID_PREFIX = "apikey-";
export const API_KEY_PROVIDER_MAX = 8;
export const API_KEY_PROVIDER_LABEL_MAX = 40;
export const API_KEY_MAX_CHARS = 512;
export const API_KEY_MODELS_MAX = 20;
export const API_KEY_MODEL_NAME_MAX = 100;
const SLUG_MAX = 24;
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._:/@-]+$/u;

/** The text the key field and the sidecar accept. The apiKey is a plain string here so a schema error never echoes it. */
export const ApiKeyProviderActionInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("save"),
    label: Schema.String,
    baseUrl: Schema.String,
    models: Schema.optional(Schema.Array(Schema.String)),
    apiKey: Schema.String,
  }),
  // A blank or absent apiKey keeps the saved key. The instance id never changes.
  Schema.Struct({
    action: Schema.Literal("update"),
    instanceId: Schema.String,
    label: Schema.optional(Schema.String),
    baseUrl: Schema.optional(Schema.String),
    models: Schema.optional(Schema.Array(Schema.String)),
    apiKey: Schema.optional(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("remove"), instanceId: Schema.String }),
  // Sends one request to the saved host. Answers with an `ApiKeyProviderTestResult`.
  Schema.Struct({ action: Schema.Literal("test"), instanceId: Schema.String }),
]);
export type ApiKeyProviderActionInput = typeof ApiKeyProviderActionInput.Type;

export const ApiKeyProviderEntry = Schema.Struct({
  instanceId: Schema.String,
  label: Schema.String,
  host: Schema.String,
  /** The saved address. It has no user info, query or fragment, so it is not secret. The Edit form fills from it. */
  baseUrl: Schema.String,
  /** Model names are not secret. */
  models: Schema.Array(Schema.String),
  hasKey: Schema.Literal(true),
});
export type ApiKeyProviderEntry = typeof ApiKeyProviderEntry.Type;

export const ApiKeyProviderList = Schema.Struct({ entries: Schema.Array(ApiKeyProviderEntry) });
export type ApiKeyProviderList = typeof ApiKeyProviderList.Type;

/** The answer to `test`. The message is written by Orbit. It never holds the key or a response body. */
export const ApiKeyProviderTestResult = Schema.Struct({ ok: Schema.Boolean, message: Schema.String });
export type ApiKeyProviderTestResult = typeof ApiKeyProviderTestResult.Type;

export const ApiKeyProviderActionResult = Schema.Union([ApiKeyProviderList, ApiKeyProviderTestResult]);
export type ApiKeyProviderActionResult = typeof ApiKeyProviderActionResult.Type;

export class ApiKeyProviderError extends Schema.TaggedError<ApiKeyProviderError>()(
  "ApiKeyProviderError",
  { message: Schema.String },
) {}

// ---- Validation. Pure, so the web form and the sidecar apply the same rules. ----

export type Validated<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly message: string };

const fail = (message: string): Validated<never> => ({ ok: false, message });
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/u;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/u;

/** A base URL: https (http only for a loopback host), no user info, no query, no fragment. No trailing slash. */
export function validateBaseUrl(raw: string): Validated<string> {
  const text = raw.trim();
  if (text.length === 0) return fail("Enter a base URL.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fail("The base URL is not a valid URL.");
  }
  if (url.hostname.length === 0) return fail("The base URL has no host.");
  if (url.username !== "" || url.password !== "") {
    return fail("The base URL must not contain a user name or password.");
  }
  if (url.search !== "" || url.hash !== "" || text.includes("?") || text.includes("#")) {
    return fail("The base URL must not have a query or a fragment.");
  }
  if (url.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      return fail("The base URL must use https. http works only for localhost.");
    }
  } else if (url.protocol !== "https:") {
    return fail("The base URL must use https.");
  }
  return { ok: true, value: `${url.protocol}//${url.host}${url.pathname}`.replace(/\/+$/u, "") };
}

/** The host (with port) that receives the key. */
export function hostOfBaseUrl(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return "";
  }
}

export function validateApiKey(raw: string): Validated<string> {
  const key = raw.trim();
  if (key.length === 0) return fail("Enter an API key.");
  if (key.length > API_KEY_MAX_CHARS) return fail(`The API key is longer than ${API_KEY_MAX_CHARS} characters.`);
  if (CONTROL_OR_SPACE.test(key)) return fail("The API key must not contain spaces or control characters.");
  return { ok: true, value: key };
}

export function validateLabel(raw: string): Validated<string> {
  const label = raw.trim();
  if (label.length === 0) return fail("Enter a name.");
  if (label.length > API_KEY_PROVIDER_LABEL_MAX) {
    return fail(`The name is longer than ${API_KEY_PROVIDER_LABEL_MAX} characters.`);
  }
  if (CONTROL.test(label)) return fail("The name must not contain control characters.");
  return { ok: true, value: label };
}

/** `apikey-custom-<slug>`: the slug is [a-z0-9-], at most 24 characters, and not in `taken`. */
export function customInstanceId(label: string, taken: ReadonlySet<string>): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .slice(0, SLUG_MAX)
      .replace(/^-+|-+$/gu, "") || "provider";
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? "" : `-${n}`;
    const slug = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/u, "")}${suffix}`;
    const id = `${API_KEY_PROVIDER_ID_PREFIX}custom-${slug}`;
    if (!taken.has(id)) return id;
  }
}

/** One name per line or comma separated. Empty parts are dropped. */
export const parseModelNames = (text: string): ReadonlyArray<string> =>
  text
    .split(/[\n,]/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

/** Names are trimmed and de-duplicated. At most 20 remain. Each has 1 to 100 characters from `[A-Za-z0-9._:/@-]`. */
export function validateModelNames(raw: ReadonlyArray<string>): Validated<ReadonlyArray<string>> {
  const names: string[] = [];
  for (const entry of raw) {
    const name = entry.trim();
    if (name.length === 0) return fail("A model name is empty.");
    if (name.length > API_KEY_MODEL_NAME_MAX) {
      return fail(`A model name is longer than ${API_KEY_MODEL_NAME_MAX} characters.`);
    }
    if (!MODEL_NAME_PATTERN.test(name)) {
      return fail("A model name may use only letters, digits and . _ : / @ -");
    }
    if (!names.includes(name)) names.push(name);
  }
  if (names.length > API_KEY_MODELS_MAX) return fail(`Use at most ${API_KEY_MODELS_MAX} model names.`);
  return { ok: true, value: names };
}

/** What the form needs before Save is allowed. The same rules run in the sidecar. */
export function validateApiKeyProviderForm(input: {
  readonly label: string;
  readonly baseUrl: string;
  readonly models: ReadonlyArray<string>;
  readonly apiKey: string;
}): Validated<{
  readonly label: string;
  readonly baseUrl: string;
  readonly models: ReadonlyArray<string>;
  readonly apiKey: string;
}> {
  const key = validateApiKey(input.apiKey);
  if (!key.ok) return key;
  const label = validateLabel(input.label);
  if (!label.ok) return label;
  const url = validateBaseUrl(input.baseUrl);
  if (!url.ok) return url;
  const models = validateModelNames(input.models);
  if (!models.ok) return models;
  return {
    ok: true,
    value: { label: label.value, baseUrl: url.value, models: models.value, apiKey: key.value },
  };
}
