// @effect-diagnostics nodeBuiltinImport:off effectFnOpportunity:off globalFetchInEffect:off globalJsonInEffect:off - makes and removes the small per-provider home folders; the test button sends one plain fetch with redirect refused and a fixed timeout (ADR-093), and the JSON body is a constant shape.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  API_KEY_PROVIDER_ID_PREFIX,
  API_KEY_PROVIDER_MAX,
  ApiKeyProviderError,
  customInstanceId,
  hostOfBaseUrl,
  ProviderDriverKind,
  ProviderInstanceId,
  validateApiKey,
  validateApiKeyProviderForm,
  validateBaseUrl,
  validateLabel,
  validateModelNames,
  type ApiKeyProviderActionInput,
  type ApiKeyProviderList,
  type ApiKeyProviderTestResult,
  type ProviderInstanceConfig,
} from "@orbit/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";

// ADR-092 and ADR-093. API key providers. Each one is a Claude provider instance with its own
// endpoint, its own key and its own home folder. The key goes in once and never comes back. This
// service touches only instances whose id starts with `apikey-`. That includes `apikey-deepseek`
// from the old preset.

const SAFE_INSTANCE_ID = /^apikey-[a-z0-9-]+$/u;
const KEY_VARIABLE = "ANTHROPIC_API_KEY";
const URL_VARIABLE = "ANTHROPIC_BASE_URL";
const DEFAULT_TEST_MODEL = "claude-haiku-5-5";
const DEFAULT_TEST_TIMEOUT_MS = 15_000;

/** The chat provider instance for one API key provider. `apiKey: null` keeps the key that is stored. */
export function apiKeyInstanceConfig(input: {
  readonly label: string;
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly homePath: string;
  readonly models: ReadonlyArray<string>;
  /** The old config of an instance that is edited. Its other fields stay. */
  readonly previousConfig?: Readonly<Record<string, unknown>>;
}): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: input.label,
    enabled: true,
    config: {
      ...input.previousConfig,
      homePath: input.homePath,
      ...(input.models.length > 0 || input.previousConfig?.customModels !== undefined
        ? { customModels: [...input.models] }
        : {}),
    },
    environment: [
      { name: URL_VARIABLE, value: input.baseUrl, sensitive: false },
      // A sensitive value is moved to the secret store when the settings are saved. Settings.json keeps a mark only.
      // An empty value with `valueRedacted` is the mark: the settings layer keeps the stored secret.
      input.apiKey === null
        ? { name: KEY_VARIABLE, value: "", sensitive: true, valueRedacted: true }
        : { name: KEY_VARIABLE, value: input.apiKey, sensitive: true },
    ],
  };
}

/** The fixed text for each answer of the provider. It never holds the key or a body. */
export function testMessageForStatus(status: number): ApiKeyProviderTestResult {
  if (status >= 200 && status < 300) return { ok: true, message: "Connected." };
  if (status === 401 || status === 403) return { ok: false, message: "The provider rejected the key." };
  if (status === 404) return { ok: false, message: "No Claude-style endpoint at this address." };
  if (status === 400 || status === 422) {
    return {
      ok: false,
      message: "The provider answered but did not accept the test model. Add its model name and test again.",
    };
  }
  if (status === 429) return { ok: false, message: "The provider is rate limiting. The key looks valid." };
  if (status >= 500) return { ok: false, message: "The provider had an error. Try again later." };
  return { ok: false, message: "The provider answered with an unexpected status." };
}

export class ApiKeyProviders extends Context.Service<
  ApiKeyProviders,
  {
    readonly list: Effect.Effect<ApiKeyProviderList, ApiKeyProviderError>;
    /** `save`, `update` and `remove` answer with the list. */
    readonly act: (
      input: Exclude<ApiKeyProviderActionInput, { action: "test" }>,
    ) => Effect.Effect<ApiKeyProviderList, ApiKeyProviderError>;
    /** One request to the saved host. Only one runs at a time. */
    readonly test: (instanceId: string) => Effect.Effect<ApiKeyProviderTestResult, ApiKeyProviderError>;
  }
>()("orbit/apiKeyProviders/ApiKeyProviders") {}

// The text of a failure never holds the key: only our own messages and file or settings errors pass.
const toError = (cause: unknown) =>
  Schema.is(ApiKeyProviderError)(cause)
    ? cause
    : new ApiKeyProviderError({
        message: cause instanceof Error ? cause.message : "The API key provider action failed.",
      });

const refuse = (message: string) => new ApiKeyProviderError({ message });

const envValue = (instance: ProviderInstanceConfig, name: string): string | undefined => {
  const value = instance.environment?.find((variable) => variable.name === name)?.value;
  return typeof value === "string" ? value : undefined;
};

const savedModels = (instance: ProviderInstanceConfig): ReadonlyArray<string> => {
  const models = (instance.config as { customModels?: unknown } | undefined)?.customModels;
  return Array.isArray(models) ? models.filter((model): model is string => typeof model === "string") : [];
};

export const layerWith = (options: { readonly testTimeoutMs?: number }) =>
  Layer.effect(
    ApiKeyProviders,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const settings = yield* ServerSettingsService;
      const root = NodePath.join(config.stateDir, "api-key-providers");
      const testTimeoutMs = options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
      let testRunning = false;

      const ownIds = Effect.gen(function* () {
        const current = yield* settings.getSettings.pipe(Effect.mapError(toError));
        return {
          current,
          ids: Object.keys(current.providerInstances).filter((id) => id.startsWith(API_KEY_PROVIDER_ID_PREFIX)),
        };
      });

      // The pattern also blocks a path like `apikey-../x`.
      const ownInstance = (instanceId: string) =>
        Effect.gen(function* () {
          if (!SAFE_INSTANCE_ID.test(instanceId)) return yield* refuse("That is not an API key provider.");
          const { current, ids } = yield* ownIds;
          if (!ids.includes(instanceId)) return yield* refuse("That API key provider does not exist.");
          return current.providerInstances[ProviderInstanceId.make(instanceId)]!;
        });

      const list: Effect.Effect<ApiKeyProviderList, ApiKeyProviderError> = Effect.gen(function* () {
        const { current, ids } = yield* ownIds;
        return {
          entries: ids.map((id) => {
            const instance = current.providerInstances[ProviderInstanceId.make(id)]!;
            const url = envValue(instance, URL_VARIABLE);
            return {
              instanceId: id,
              label: instance.displayName ?? id,
              host: url === undefined ? "" : hostOfBaseUrl(url),
              baseUrl: url ?? "",
              models: savedModels(instance),
              hasKey: true as const,
            };
          }),
        };
      });

      const makeHome = (instanceId: string) =>
        Effect.try({
          try: () => {
            const homePath = NodePath.join(root, instanceId, "claude-home");
            NodeFS.mkdirSync(homePath, { recursive: true, mode: 0o700 });
            // mkdir mode is masked by umask, so set it again.
            NodeFS.chmodSync(homePath, 0o700);
            return homePath;
          },
          catch: toError,
        });

      const save = (input: Extract<ApiKeyProviderActionInput, { action: "save" }>) =>
        Effect.gen(function* () {
          const form = validateApiKeyProviderForm({
            label: input.label,
            baseUrl: input.baseUrl,
            models: input.models ?? [],
            apiKey: input.apiKey,
          });
          if (!form.ok) return yield* refuse(form.message);
          const { ids } = yield* ownIds;
          if (ids.length >= API_KEY_PROVIDER_MAX) {
            return yield* refuse(`You can save at most ${API_KEY_PROVIDER_MAX} API key providers. Remove one first.`);
          }
          const instanceId = customInstanceId(form.value.label, new Set(ids));
          const homePath = yield* makeHome(instanceId);
          yield* settings
            .updateProviderInstance({
              operation: "upsert",
              instanceId: ProviderInstanceId.make(instanceId),
              instance: apiKeyInstanceConfig({
                label: form.value.label,
                baseUrl: form.value.baseUrl,
                apiKey: form.value.apiKey,
                homePath,
                models: form.value.models,
              }),
            })
            .pipe(Effect.mapError(toError));
        });

      const update = (input: Extract<ApiKeyProviderActionInput, { action: "update" }>) =>
        Effect.gen(function* () {
          const instance = yield* ownInstance(input.instanceId);
          const label = validateLabel(input.label ?? instance.displayName ?? input.instanceId);
          if (!label.ok) return yield* refuse(label.message);
          const url = validateBaseUrl(input.baseUrl ?? envValue(instance, URL_VARIABLE) ?? "");
          if (!url.ok) return yield* refuse(url.message);
          const models = validateModelNames(input.models ?? savedModels(instance));
          if (!models.ok) return yield* refuse(models.message);
          // A blank key keeps the stored one. The value never passes through this service.
          const hasNewKey = input.apiKey !== undefined && input.apiKey.trim().length > 0;
          const key = hasNewKey ? validateApiKey(input.apiKey ?? "") : null;
          if (key !== null && !key.ok) return yield* refuse(key.message);
          const homePath = yield* makeHome(input.instanceId);
          yield* settings
            .updateProviderInstance({
              operation: "upsert",
              instanceId: ProviderInstanceId.make(input.instanceId),
              instance: apiKeyInstanceConfig({
                label: label.value,
                baseUrl: url.value,
                apiKey: key?.ok === true ? key.value : null,
                homePath,
                models: models.value,
                ...(instance.config === undefined ? {} : { previousConfig: instance.config as Readonly<Record<string, unknown>> }),
              }),
            })
            .pipe(Effect.mapError(toError));
        });

      const remove = (instanceId: string) =>
        Effect.gen(function* () {
          yield* ownInstance(instanceId);
          yield* settings
            .updateProviderInstance({ operation: "remove", instanceId: ProviderInstanceId.make(instanceId) })
            .pipe(Effect.mapError(toError));
          yield* Effect.try({
            try: () => NodeFS.rmSync(NodePath.join(root, instanceId), { recursive: true, force: true }),
            catch: toError,
          });
        });

      // One POST. The key goes only in the x-api-key header. The body is never read, so it can never leak.
      const probe = (input: {
        readonly baseUrl: string;
        readonly apiKey: string;
        readonly model: string;
      }): Effect.Effect<ApiKeyProviderTestResult> =>
        Effect.tryPromise({
          try: async () => {
            const response = await fetch(`${input.baseUrl}/v1/messages`, {
              method: "POST",
              headers: {
                "x-api-key": input.apiKey,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
              },
              body: JSON.stringify({
                model: input.model,
                max_tokens: 1,
                messages: [{ role: "user", content: "hi" }],
              }),
              redirect: "error",
              signal: AbortSignal.timeout(testTimeoutMs),
            });
            await response.body?.cancel();
            return response.status;
          },
          catch: () => "unreachable" as const,
        }).pipe(
          Effect.match({
            onFailure: () => ({ ok: false, message: `Could not reach ${hostOfBaseUrl(input.baseUrl)}.` }),
            onSuccess: testMessageForStatus,
          }),
        );

      const test = (instanceId: string) =>
        Effect.gen(function* () {
          const instance = yield* ownInstance(instanceId);
          if (testRunning) return yield* refuse("A test is already running.");
          const baseUrl = envValue(instance, URL_VARIABLE) ?? "";
          const apiKey = envValue(instance, KEY_VARIABLE) ?? "";
          if (baseUrl === "" || apiKey === "") return yield* refuse("This provider has no saved key or address.");
          testRunning = true;
          return yield* probe({ baseUrl, apiKey, model: savedModels(instance)[0] ?? DEFAULT_TEST_MODEL }).pipe(
            Effect.ensuring(Effect.sync(() => (testRunning = false))),
          );
        });

      return ApiKeyProviders.of({
        list,
        act: (input) =>
          (input.action === "save" ? save(input) : input.action === "update" ? update(input) : remove(input.instanceId)).pipe(
            Effect.andThen(list),
          ),
        test,
      });
    }),
  );

export const layer = layerWith({});
