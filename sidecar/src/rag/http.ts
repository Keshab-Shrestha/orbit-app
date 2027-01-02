import { companionRoute } from "../assistance/Companion.ts";
import {workflowPilotRoute} from "../workflows/WorkflowPilotRoute.ts";
import { botRoute } from "../workflows/BotRoute.ts";
import { projectBotRoute } from "../bots/ProjectBots.ts";
import {operationRoute} from "../workflows/OperationRoute.ts";
import { workflowInsightsRoute } from "../workflows/WorkflowInsights.ts";
import { githubCalendarRoute } from "../background/GitHubCalendar.ts";
import { watchRoute } from "../assistance/PersonalWatch.ts";
import {personalBriefingRoute} from "../assistance/PersonalBriefing.ts";
import { intelligenceRoute } from "../improve/Intelligence.ts";
import { learningRoute } from "../improve/ContinuousLearning.ts";
import { projectIssuesRoute } from "../background/ProjectIssues.ts";
import { macResourcesRoute } from "../background/MacResourcesRoute.ts";
import {routingRoute} from "../agents/TaskRoutingRoute.ts";
import { evaluationRoute } from "../agents/AgentEvaluationRoute.ts";
import { journalRoute } from "../background/MacJournal.ts";
import { lessonRoute } from "../improve/RunLessons.ts";
import { checkpointRoute, historyRoute, styleRoute } from "./projectHistory.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as SqlClient from "effect/sql/SqlClient";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { ServerConfig } from "../config.ts";
import { inspectMac, answerLocal, startOllama, managePull } from "./macSetup.ts";
import { continuityRoute } from "./continuity.ts";
import { recallRoute } from "./chatRecall.ts";
import { localEmbeddingsRoute } from "./localEmbeddings.ts";
import { memoryVectorsRoute } from "./memoryVectors.ts";
import { researchRoute } from "./research.ts";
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
import { AuthProvidersManageScope, isSecretReference } from "@orbit/contracts";
import { authenticateRawRouteWithScope, requireOperateScope } from "../http.ts";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";

const NO_STORE = { "cache-control": "no-store" };

const ExtractBody = Schema.Struct({
  fileName: Schema.String,
  mimeType: Schema.String,
  dataBase64: Schema.String,
  approved: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
});

const EmbedBody = Schema.Struct({
  texts: Schema.Array(Schema.String),
  model: Schema.optionalKey(Schema.String),
});

const AskBody = Schema.Struct({
  question: Schema.String,
  contextBlock: Schema.String,
  approved: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
});

interface ResolvedKeys {
  readonly openrouterKey: string | null;
  readonly openaiKey: string | null;
}

const resolveApiKeys = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const settings = yield* settingsService.getSettings;

  const readSecret = (raw: unknown): Effect.Effect<string | null> => {
    if (typeof raw === "string" && raw.trim() !== "") return Effect.succeed(raw.trim());
    if (isSecretReference(raw)) {
      return requireSettingsSecret(resolver, raw).pipe(
        Effect.map((val) => val.trim() || null),
        Effect.orElseSucceed(() => null),
      );
    }
    return Effect.succeed(null);
  };

  const envOpenRouter = yield* Config.option(Config.String("OPENROUTER_API_KEY")).pipe(
    Effect.map((opt) => Option.getOrNull(opt)?.trim() || null),
    Effect.orElseSucceed(() => null),
  );
  const envOpenAi = yield* Config.option(Config.String("OPENAI_API_KEY")).pipe(
    Effect.map((opt) => Option.getOrNull(opt)?.trim() || null),
    Effect.orElseSucceed(() => null),
  );

  let openrouterKey =
    (yield* readSecret(settings.cloudSpeechCredentials?.openrouter)) ?? envOpenRouter;
  let openaiKey = (yield* readSecret(settings.cloudSpeechCredentials?.openai)) ?? envOpenAi;

  const instances = Object.values(settings.providerInstances ?? {});
  for (const inst of instances) {
    if (!inst || typeof inst !== "object") continue;
    const rec = inst as unknown as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.toLowerCase() : "";
    const provider = typeof rec.provider === "string" ? rec.provider.toLowerCase() : "";
    const baseUrl = typeof rec.baseUrl === "string" ? rec.baseUrl.toLowerCase() : "";
    const keyVal = (yield* readSecret(rec.apiKey)) ?? (yield* readSecret(rec.secretRef));
    if (!keyVal) continue;
    if (!openrouterKey && (id.includes("openrouter") || baseUrl.includes("openrouter"))) {
      openrouterKey = keyVal;
    } else if (
      !openaiKey &&
      (provider === "codex" || provider === "openai" || id.includes("openai"))
    ) {
      if (keyVal.startsWith("sk-")) openaiKey = keyVal;
    }
  }

  return { openrouterKey, openaiKey } satisfies ResolvedKeys;
});

function pickChatEndpoint(
  keys: ResolvedKeys,
  provider?: string,
  model?: string,
): { url: string; key: string; model: string; providerName: string } | null {
  const pref = (provider ?? "auto").toLowerCase();
  if ((pref === "openrouter" || pref === "auto") && keys.openrouterKey) {
    return {
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: keys.openrouterKey,
      model: model?.trim() || "google/gemini-2.5-flash",
      providerName: "openrouter",
    };
  }
  if (keys.openaiKey) {
    return {
      url: "https://api.openai.com/v1/chat/completions",
      key: keys.openaiKey,
      model: model?.trim() || "gpt-4.1-mini",
      providerName: "openai",
    };
  }
  if (keys.openrouterKey) {
    return {
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: keys.openrouterKey,
      model:
        model?.trim() ||
        (pref === "claude"
          ? "anthropic/claude-sonnet-4"
          : pref === "codex"
            ? "openai/gpt-4.1"
            : "google/gemini-2.5-flash"),
      providerName: "openrouter",
    };
  }
  return null;
}

const postProviderJson = Effect.fn("rag.postProviderJson")(function* (
  url: string,
  apiKey: string,
  payload: unknown,
) {
  const client = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.bearerToken(apiKey),
    HttpClientRequest.bodyJsonUnsafe(payload),
  );
  const response = yield* client.execute(request);
  if (response.status >= 400) {
    const errText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    return {
      ok: false as const,
      status: response.status,
      error: errText.slice(0, 200),
      data: null,
    };
  }
  const data = yield* response.json;
  return { ok: true as const, status: response.status, error: "", data };
});

// A route here spends the owner's provider key, so it needs a signed-in session (see requireOperateScope).
const postRoute = <E, R>(
  path: HttpRouter.PathInput,
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) => HttpRouter.add("POST", path, requireOperateScope(handler));

const extractRoute = postRoute(
  "/api/rag/extract",
  Effect.gen(function* () {
    const body = yield* HttpServerRequest.schemaBodyJson(ExtractBody);
    const keys = yield* resolveApiKeys;
    const target = pickChatEndpoint(keys, desktopRouting ? body.approved : "auto", body.model);
    if (desktopRouting && (!body.approved || target?.providerName !== body.approved)) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Approve an available vision provider first." },
        { status: 400, headers: NO_STORE },
      );
    }
    if (!target) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: false,
          error:
            "No OpenRouter or OpenAI key configured in Settings for multimodal vision extraction.",
        },
        { status: 400, headers: NO_STORE },
      );
    }

    const dataUri = body.dataBase64.startsWith("data:")
      ? body.dataBase64
      : `data:${body.mimeType};base64,${body.dataBase64}`;
    const isImage = body.mimeType.startsWith("image/");
    const userContent = isImage
      ? [
          {
            type: "text",
            text: `Extract all readable text, headings, formulas, diagrams, and key study concepts from this image (${body.fileName}). Return clean Markdown.`,
          },
          { type: "image_url", image_url: { url: dataUri } },
        ]
      : [
          {
            type: "text",
            text: `Extract the readable text and key study notes from this file (${body.fileName}). Return clean Markdown.`,
          },
        ];

    const res = yield* postProviderJson(target.url, target.key, {
      model: target.model,
      messages: [
        {
          role: "system",
          content:
            "You are a precise study document & OCR extractor. Preserve formulas, tables, headings, and key facts cleanly in Markdown.",
        },
        { role: "user", content: userContent },
      ],
      temperature: 0.1,
    });

    if (!res.ok) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: `Provider returned ${res.status}: ${res.error}` },
        { status: 502, headers: NO_STORE },
      );
    }

    const parsed = res.data as { choices?: Array<{ message?: { content?: string } }> };
    const text = parsed.choices?.[0]?.message?.content?.trim() ?? "";
    return HttpServerResponse.jsonUnsafe(
      { ok: true, text, model: target.model, provider: target.providerName },
      { headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { ok: false, error: err instanceof Error ? err.message : "Extraction failed" },
          { status: 400, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

const embedRoute = postRoute(
  "/api/rag/embed",
  Effect.gen(function* () {
    // Desktop Memory has a separate, loopback-only embedding route.
    if (desktopRouting)
      return HttpServerResponse.jsonUnsafe(
        { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 },
        { headers: NO_STORE },
      );
    const body = yield* HttpServerRequest.schemaBodyJson(EmbedBody);
    const keys = yield* resolveApiKeys;
    const useOpenRouter = Boolean(keys.openrouterKey);
    const apiKey = keys.openrouterKey ?? keys.openaiKey;
    if (!apiKey) {
      return HttpServerResponse.jsonUnsafe(
        { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 },
        { headers: NO_STORE },
      );
    }

    const url = useOpenRouter
      ? "https://openrouter.ai/api/v1/embeddings"
      : "https://api.openai.com/v1/embeddings";
    const model =
      body.model?.trim() ||
      (useOpenRouter ? "openai/text-embedding-3-small" : "text-embedding-3-small");

    const res = yield* postProviderJson(url, apiKey, {
      model,
      input: body.texts.slice(0, 24),
    });

    if (!res.ok) {
      return HttpServerResponse.jsonUnsafe(
        { available: false, vectors: [], model, totalTokens: 0 },
        { headers: NO_STORE },
      );
    }

    const parsed = res.data as {
      data?: Array<{ embedding?: number[] }>;
      usage?: { total_tokens?: number };
    };
    const vectors = (parsed.data ?? []).map((d) => d.embedding ?? []);
    const totalTokens = parsed.usage?.total_tokens ?? 0;
    return HttpServerResponse.jsonUnsafe(
      { available: true, vectors, model, totalTokens },
      { headers: NO_STORE },
    );
  }).pipe(
    Effect.orElseSucceed(() =>
      HttpServerResponse.jsonUnsafe(
        { available: false, vectors: [], model: "local-hybrid-256d", totalTokens: 0 },
        { headers: NO_STORE },
      ),
    ),
  ),
);

const setupRoute = postRoute(
  "/api/rag/mac-setup",
  Effect.gen(function* () {
    if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
    const body = yield* HttpServerRequest.schemaBodyJson(
      Schema.Struct({ action: Schema.String, id: Schema.optionalKey(Schema.String) }),
    );
    const { stateDir } = yield* ServerConfig;
    if (["pull", "cancel", "progress"].includes(body.action)) {
      yield* authenticateRawRouteWithScope(AuthProvidersManageScope);
      const clock = yield* Clock.Clock;
      return HttpServerResponse.jsonUnsafe(
        managePull(
          stateDir,
          body.action,
          () => clock.currentTimeMillisUnsafe(),
          yield* (yield* SecureRandom.SecureRandom).uuidV4(),
          body.id,
        ),
        { headers: NO_STORE },
      );
    }
    if (body.action === "start-ollama") {
      yield* authenticateRawRouteWithScope(AuthProvidersManageScope);
      const started = yield* Effect.tryPromise({
        try: () => startOllama(),
        catch: () => ({ _tag: "MacSetupUnavailable" as const }),
      }).pipe(Effect.isSuccess);
      return HttpServerResponse.jsonUnsafe({ started }, { headers: NO_STORE });
    }
    if (body.action !== "scan") return HttpServerResponse.empty({ status: 400 });
    const db = yield* Effect.serviceOption(SqlClient.SqlClient);
    const database = Option.isSome(db)
      ? yield* db.value`SELECT count(*) FROM sqlite_master`.pipe(Effect.isSuccess)
      : null;
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    const snapshot = yield* Effect.promise((signal) => inspectMac(stateDir, signal));
    return HttpServerResponse.jsonUnsafe(
      {
        ...snapshot,
        database,
        speech: settings.speechModelId,
        configured: Object.values(settings.providerInstances ?? {}).map((i) => i.driver),
      },
      { headers: NO_STORE },
    );
  }),
);

const askRoute = postRoute(
  "/api/rag/ask",
  Effect.gen(function* () {
    const body = yield* HttpServerRequest.schemaBodyJson(AskBody);
    if (desktopRouting) {
      if (body.provider === "ollama") {
        const result = yield* Effect.tryPromise({
          try: (signal) => answerLocal(body.model ?? "", body.question, body.contextBlock, signal),
          catch: () => ({ _tag: "MacSetupUnavailable" as const }),
        }).pipe(
          Effect.orElseSucceed(() => ({
            ok: false,
            error: "Local answer unavailable. Check Ollama and the selected model. No cloud retry.",
          })),
        );
        return HttpServerResponse.jsonUnsafe(result, { headers: NO_STORE });
      }
      if (
        !body.provider ||
        !["openai", "openrouter"].includes(body.provider) ||
        body.approved !== body.provider
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            ok: false,
            error: "Choose a local model or approve sharing this question and excerpts.",
          },
          { status: 400, headers: NO_STORE },
        );
      }
    }
    const keys = yield* resolveApiKeys;
    const target = pickChatEndpoint(keys, body.provider, body.model);
    if (desktopRouting && target?.providerName !== body.provider)
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "Connect the selected provider first." },
        { headers: NO_STORE },
      );
    if (!target) {
      return HttpServerResponse.jsonUnsafe(
        {
          ok: false,
          error:
            "Configure an OpenRouter or OpenAI API key in Settings (Voice / Providers) to enable AI answers. Hybrid Graph-RAG retrieval still works locally.",
        },
        { status: 400, headers: NO_STORE },
      );
    }

    const res = yield* postProviderJson(target.url, target.key, {
      model: target.model,
      messages: [
        {
          role: "system",
          content:
            "You are Orbit's Study & Memory RAG assistant. Answer accurately using ONLY the provided numbered context chunks. Cite sources inline using [1], [2], etc. If the context does not contain the answer, say so clearly.",
        },
        {
          role: "user",
          content: `Context:\n${body.contextBlock}\n\nQuestion: ${body.question}`,
        },
      ],
      temperature: 0.2,
    });

    if (!res.ok) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: `Provider returned ${res.status}: ${res.error}` },
        { status: 502, headers: NO_STORE },
      );
    }

    const parsed = res.data as { choices?: Array<{ message?: { content?: string } }> };
    const answer = parsed.choices?.[0]?.message?.content?.trim() ?? "";
    return HttpServerResponse.jsonUnsafe(
      {
        ok: true,
        answer,
        model: (parsed as { model?: string }).model ?? "Unknown",
        provider: target.providerName,
      },
      { headers: NO_STORE },
    );
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { ok: false, error: err instanceof Error ? err.message : "Q&A failed" },
          { status: 400, headers: NO_STORE },
        ),
      ),
    ),
  ),
);

export const layer = Layer.mergeAll(
  setupRoute,
  extractRoute,
  embedRoute,
  askRoute,
  researchRoute,
  localEmbeddingsRoute,
  memoryVectorsRoute,
  companionRoute, botRoute, projectBotRoute, operationRoute, workflowInsightsRoute, workflowPilotRoute, githubCalendarRoute, watchRoute, personalBriefingRoute, learningRoute, intelligenceRoute, projectIssuesRoute, macResourcesRoute, journalRoute, routingRoute, evaluationRoute, continuityRoute, recallRoute, checkpointRoute, historyRoute, styleRoute, lessonRoute,
).pipe(Layer.provide(FetchHttpClient.layer));
