// @effect-diagnostics nodeBuiltinImport:off effectFnOpportunity:off - reads the small gateway config file and makes the folders.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  OmniRouteError,
  ProviderDriverKind,
  ProviderInstanceId,
  type OmniRouteActionInput,
  type OmniRouteStatus,
  type ProviderInstanceConfig,
} from "@orbit/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  createOmniRouteProcess,
  OMNIROUTE_DEFAULT_PORT,
  type OmniRouteProcessOptions,
} from "./OmniRouteProcess.ts";

// ADR-091. The local OmniRoute gateway. Start and stop run only when the owner asks. The API key is
// write-only: the store keeps it, and no status or log holds it.

const API_KEY_SECRET = "omniroute-api-key";
export const OMNIROUTE_INSTANCE_ID = ProviderInstanceId.make("omniroute");
const DEFAULT_BINARY = "omniroute";

/** The chat provider instance that sends Claude requests through the gateway. */
export function omniRouteInstanceConfig(input: {
  readonly port: number;
  readonly homePath: string;
  readonly apiKey: string;
}): ProviderInstanceConfig {
  return {
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "OmniRoute",
    enabled: true,
    config: { homePath: input.homePath },
    environment: [
      { name: "ANTHROPIC_BASE_URL", value: `http://127.0.0.1:${input.port}`, sensitive: false },
      // A sensitive value is moved to the secret store when the settings are saved. Settings.json keeps a mark only.
      { name: "ANTHROPIC_API_KEY", value: input.apiKey, sensitive: true },
      { name: "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY", value: "1", sensitive: false },
    ],
  };
}

type GatewayOptions = Pick<
  OmniRouteProcessOptions,
  "port" | "env" | "healthTimeoutMs" | "healthPollMs" | "killGraceMs"
>;

export class OmniRouteGateway extends Context.Service<
  OmniRouteGateway,
  {
    readonly status: Effect.Effect<OmniRouteStatus, OmniRouteError>;
    readonly act: (input: OmniRouteActionInput) => Effect.Effect<OmniRouteStatus, OmniRouteError>;
  }
>()("orbit/gateway/OmniRouteGateway") {}

const toError = (cause: unknown) =>
  new OmniRouteError({ message: cause instanceof Error ? cause.message : "The gateway action failed." });

export const layerWith = (options: GatewayOptions = {}) =>
  Layer.effect(
    OmniRouteGateway,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const secrets = yield* ServerSecretStore;
      const settings = yield* ServerSettingsService;
      const dir = NodePath.join(config.stateDir, "gateway");
      const homePath = NodePath.join(dir, "claude-home");
      const port = options.port ?? OMNIROUTE_DEFAULT_PORT;

      const binaryPath = () => {
        try {
          const parsed = JSON.parse(NodeFS.readFileSync(NodePath.join(dir, "config.json"), "utf8")) as {
            binaryPath?: unknown;
          };
          return typeof parsed.binaryPath === "string" && parsed.binaryPath.trim().length > 0
            ? parsed.binaryPath.trim()
            : DEFAULT_BINARY;
        } catch {
          return DEFAULT_BINARY;
        }
      };
      const processHandle = createOmniRouteProcess({ ...options, dir, port, binaryPath });

      // An earlier sidecar may have left a server. Stop it. A failed stop is not a start failure.
      yield* Effect.promise(() => processHandle.reapOrphan()).pipe(Effect.ignore);
      yield* Effect.addFinalizer(() => Effect.promise(() => processHandle.stop()).pipe(Effect.ignore));

      const readKey = secrets
        .get(API_KEY_SECRET)
        .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))), Effect.mapError(toError));

      const status: Effect.Effect<OmniRouteStatus, OmniRouteError> = Effect.gen(function* () {
        const key = yield* readKey;
        const current = yield* settings.getSettings.pipe(Effect.mapError(toError));
        return {
          ...processHandle.getStatus(),
          hasApiKey: Option.isSome(key),
          connected: Object.hasOwn(current.providerInstances, OMNIROUTE_INSTANCE_ID),
        };
      });

      const connect = Effect.gen(function* () {
        const key = yield* readKey;
        if (Option.isNone(key)) {
          return yield* new OmniRouteError({ message: "Save the OmniRoute API key first." });
        }
        yield* Effect.try({
          try: () => NodeFS.mkdirSync(homePath, { recursive: true, mode: 0o700 }),
          catch: toError,
        });
        yield* settings
          .updateProviderInstance({
            operation: "upsert",
            instanceId: OMNIROUTE_INSTANCE_ID,
            instance: omniRouteInstanceConfig({ port, homePath, apiKey: key.value }),
          })
          .pipe(Effect.mapError(toError));
      });

      const disconnect = settings
        .updateProviderInstance({ operation: "remove", instanceId: OMNIROUTE_INSTANCE_ID })
        .pipe(Effect.mapError(toError), Effect.asVoid);

      const run = (input: OmniRouteActionInput): Effect.Effect<void, OmniRouteError> => {
        switch (input.action) {
          case "start":
            return Effect.tryPromise({ try: () => processHandle.start(), catch: toError }).pipe(Effect.asVoid);
          case "stop":
            return Effect.tryPromise({ try: () => processHandle.stop(), catch: toError }).pipe(Effect.asVoid);
          case "setApiKey":
            return secrets
              .set(API_KEY_SECRET, new TextEncoder().encode(input.apiKey))
              .pipe(Effect.mapError(toError));
          case "clearApiKey":
            // The chat instance holds a copy of the key, so it goes too.
            return secrets.remove(API_KEY_SECRET).pipe(Effect.mapError(toError), Effect.andThen(disconnect));
          case "connectClaude":
            return connect;
          case "disconnectClaude":
            return disconnect;
        }
      };

      return OmniRouteGateway.of({
        status,
        // A failed start leaves the state `error` with the text; the caller still gets the status.
        act: (input) =>
          run(input).pipe(
            Effect.catch((error) =>
              input.action === "start" ? Effect.void : Effect.fail(error),
            ),
            Effect.andThen(status),
          ),
      });
    }),
  );

export const layer = layerWith();
