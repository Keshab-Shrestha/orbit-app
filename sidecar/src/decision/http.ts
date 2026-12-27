import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as SecretResolver from "@orbit/secret-provider-core/server/SecretResolver";
import { DECISION_PROVIDERS, isSecretReference } from "@orbit/contracts";

import { requireOperateScope } from "../http.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { LayaUnavailableError, layaClient } from "./layaClient.ts";
import {
  LAYA_TASK_KIND_QUESTIONS,
  PROVIDER_ENDPOINTS,
  layaTaskState,
  parseLayaTaskKind,
  parseTaskKind,
  taskKindMessages,
  type CloudDecisionProvider,
} from "./roles.ts";

// ADR-119. POST /api/decision/run asks a cloud "System 1" model for a quick proposal. The route is only called when the owner turned a role on
// (the window checks the setting). It reads the key of the chosen provider on the server, sends the task text, and checks the answer.
// It never approves, runs or changes anything: it returns a checked proposal.

const NO_STORE = { "cache-control": "no-store" };
const TIMEOUT = "20 seconds";

const RunBody = Schema.Struct({
  role: Schema.Literal("task_kind"),
  provider: Schema.Literals(DECISION_PROVIDERS),
  model: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  input: Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(1_000)),
    detail: Schema.String.check(Schema.isMaxLength(20_000)),
  }),
});

type FailCode = "no_key" | "no_laya" | "unsure" | "invalid_output" | "provider_error" | "bad_request";
const fail = (status: number, code: FailCode, error: string) =>
  HttpServerResponse.jsonUnsafe({ ok: false, code, error }, { status, headers: NO_STORE });

/**
 * ADR-174. The local Laya model. It needs no key and sends nothing over the network. A close call is `unsure`: the window then asks the owner to pick.
 * Laya only proposes a kind; the owner still presses "Use it".
 */
const askLaya = Effect.fn("decision.askLaya")(function* (input: { readonly title: string; readonly detail: string }, model: string) {
  const outcome = yield* Effect.promise(async () => {
    try {
      return { ok: true as const, answers: await layaClient.predict(layaTaskState(input), LAYA_TASK_KIND_QUESTIONS) };
    } catch (cause) {
      return { ok: false as const, cause };
    }
  });
  if (!outcome.ok) {
    // The detail goes to the server log. The window gets a short, fixed message.
    yield* Effect.logWarning("laya call failed", outcome.cause);
    if (outcome.cause instanceof LayaUnavailableError) return fail(503, "no_laya", outcome.cause.message);
    return fail(502, "provider_error", "Laya did not answer. Check that it is installed and its weights are cached.");
  }
  const parsed = parseLayaTaskKind(outcome.answers.kind);
  if (!parsed.ok) {
    return parsed.unsure
      ? fail(422, "unsure", "Laya is not sure about this task. Pick the kind yourself.")
      : fail(502, "invalid_output", "Laya did not answer with one of the kinds of work.");
  }
  return HttpServerResponse.jsonUnsafe(
    { ok: true, role: "task_kind", kind: parsed.kind, reason: parsed.reason, provider: "laya", model },
    { headers: NO_STORE },
  );
});

/**
 * The key for one provider: the one the owner saved (Settings > Voice, cloud keys), else the environment variable of the sidecar.
 * Unlike the memory search, no key is taken from a provider instance: a key saved for chat is not used here.
 */
const resolveDecisionKey = Effect.fn("decision.resolveKey")(function* (provider: CloudDecisionProvider) {
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const resolver = yield* SecretResolver.SecretResolver;
  const raw: unknown = settings.cloudSpeechCredentials?.[provider];
  let saved: string | null = null;
  if (typeof raw === "string" && raw.trim() !== "") saved = raw.trim();
  else if (isSecretReference(raw)) {
    saved = yield* requireSettingsSecret(resolver, raw).pipe(
      Effect.map((value) => value.trim() || null),
      Effect.orElseSucceed(() => null),
    );
  }
  if (saved !== null) return saved;
  const envName = provider === "openrouter" ? "OPENROUTER_API_KEY" : "OPENAI_API_KEY";
  return yield* Config.option(Config.String(envName)).pipe(
    Effect.map((value) => Option.getOrNull(value)?.trim() || null),
    Effect.orElseSucceed(() => null),
  );
});

const postChat = Effect.fn("decision.postChat")(function* (url: string, apiKey: string, payload: unknown) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(url).pipe(HttpClientRequest.bearerToken(apiKey), HttpClientRequest.bodyJsonUnsafe(payload)),
  );
  if (response.status >= 400) return { ok: false as const, status: response.status, data: null };
  return { ok: true as const, status: response.status, data: yield* response.json };
});

const contentOf = (data: unknown): string => {
  const choices = (data as { readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: unknown } }> } | null)?.choices;
  const content = choices?.[0]?.message?.content;
  return typeof content === "string" ? content : "";
};

const runRoute = HttpRouter.add(
  "POST",
  "/api/decision/run",
  requireOperateScope(Effect.gen(function* () {
    const body = yield* HttpServerRequest.schemaBodyJson(RunBody);
    const provider = body.provider;
    if (provider === "laya") return yield* askLaya(body.input, body.model);
    const key = yield* resolveDecisionKey(provider);
    if (key === null) {
      return fail(503, "no_key", `No ${provider === "openrouter" ? "OpenRouter" : "OpenAI"} key is saved. Save one under Settings > Voice.`);
    }
    const url = PROVIDER_ENDPOINTS[provider];
    const messages = taskKindMessages(body.input);
    const base = { model: body.model, temperature: 0, max_tokens: 120, messages };
    // Ask for a JSON answer. A model that refuses that option gets one retry without it.
    let reply = yield* postChat(url, key, { ...base, response_format: { type: "json_object" } }).pipe(Effect.timeout(TIMEOUT));
    if (!reply.ok && reply.status === 400) reply = yield* postChat(url, key, base).pipe(Effect.timeout(TIMEOUT));
    if (!reply.ok) return fail(502, "provider_error", `The provider answered with status ${reply.status}.`);
    const parsed = parseTaskKind(contentOf(reply.data));
    if (!parsed.ok) return fail(502, "invalid_output", "The model did not answer with one of the kinds of work.");
    return HttpServerResponse.jsonUnsafe(
      { ok: true, role: body.role, kind: parsed.kind, reason: parsed.reason, provider: body.provider, model: body.model,
        ...(typeof (reply.data as {model?:unknown})?.model==="string"
          ? {reportedModel:(reply.data as {model:string}).model} : {}) },
      { headers: NO_STORE },
    );
  }).pipe(
    // The detail goes to the server log. The window gets a short, fixed message.
    Effect.tapCause((cause) => Effect.logWarning("decision route failed", cause)),
    Effect.catchCause(() => Effect.succeed(fail(400, "bad_request", "The request could not be read, or the provider did not answer in time."))),
  )),
);

export const layer = runRoute.pipe(Layer.provideMerge(FetchHttpClient.layer));
