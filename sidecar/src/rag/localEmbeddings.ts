import { deferWorker } from "../background/MacResources.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { requireOperateScope } from "../http.ts";

const body = Schema.Struct({ background:Schema.optional(Schema.Boolean), texts: Schema.Array(Schema.String) });
const model = "nomic-embed-text:latest";
// Loading the model takes longer than embedding a question, so it stays loaded between messages.
const keepLoaded = "30m";
// Recent texts of any kind, for the lifetime of this desktop process. Saved note vectors are in memoryVectors.ts.
const cache = new Map<string, number[]>();

export const embed = Effect.fn("rag.localLinks")(function* (texts: readonly string[], queryFirst = false) {
  const inputs = texts.map((text,i) => (queryFirst && i === 0 ? "search_query: " : "search_document: ") + text);
  const keys = yield* Effect.tryPromise({
    try: () => Promise.all(inputs.map(async text =>
      Buffer.from(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex"))),
    catch: () => ({ _tag: "LocalEmbeddingUnavailable" } as const),
  });
  const vectors = keys.map(key => cache.get(key));
  const missing = inputs.flatMap((text,i) => vectors[i] ? [] : [{text,i}]);
  if (missing.length) {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post("http://127.0.0.1:11434/api/embed").pipe(
      HttpClientRequest.bodyJsonUnsafe({model, keep_alive: keepLoaded, input: missing.map(({text}) => text)}),
    );
    const response = yield* client.execute(request).pipe(Effect.provideService(FetchHttpClient.RequestInit, {redirect:"error"}));
    if (response.status !== 200) return yield* Effect.fail(({ _tag: "LocalEmbeddingUnavailable" } as const));
    const result = (yield* response.json) as {embeddings?: number[][]} | null;
    const rows = result?.embeddings;
    if (!Array.isArray(rows) || rows.length !== missing.length) return yield* Effect.fail(({ _tag: "LocalEmbeddingUnavailable" } as const));
    for (const [index, {i}] of missing.entries()) {
      const row = rows[index];
      if (!Array.isArray(row) || row.length !== 768 || !row.every(Number.isFinite)) return yield* Effect.fail(({ _tag: "LocalEmbeddingUnavailable" } as const));
      const length = Math.hypot(...row);
      if (!length || !Number.isFinite(length)) return yield* Effect.fail(({ _tag: "LocalEmbeddingUnavailable" } as const));
      vectors[i] = row.map(value => value/length);
      if (cache.size >= 4096) cache.delete(cache.keys().next().value!);
      cache.set(keys[i]!, vectors[i]!);
    }
  }
  return vectors;
});

export const localEmbeddingsRoute = HttpRouter.add("POST", "/api/rag/local-links", requireOperateScope(
  Effect.gen(function* () {
    if (!desktopRouting) return HttpServerResponse.empty({status:404});
    const {texts,background} = yield* HttpServerRequest.schemaBodyJson(body);
    if(background && deferWorker("memory-index")) return HttpServerResponse.empty({status:429,headers:{"Retry-After":"10"}});
    if (!texts.length || texts.length > 12 || texts.some(t => !t || t.length > 4096)) {
      return HttpServerResponse.empty({status:400});
    }
    const vectors = yield* embed(texts).pipe(Effect.timeout("45 seconds"));
    return HttpServerResponse.jsonUnsafe({vectors}, {headers:{"cache-control":"no-store"}});
  }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({status:503})))
));
