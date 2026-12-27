import { periodic } from "../background/InternalWorkers.ts";
// @effect-diagnostics effectFnOpportunity:off - thin wrappers around the plain poller.
import {
  isTelegramTokenShape,
  TelegramInboxError,
  type TelegramActionInput,
  type TelegramStatus,
} from "@orbit/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { defaultOpenAtLogin, type OpenAtLogin } from "../loginItem/OpenAtLogin.ts";
import { sendComputerCommand } from "../computer/ComputerClient.ts";
import { redactSecrets } from "./redact.ts";
import { readAutoSettings, writeAutoSettings } from "./TelegramAutoSettings.ts";
import { KEEP_AWAKE_MISSING, spawnCaffeinate, type KeepAwakeHandle, type KeepAwakeSpawner } from "./TelegramKeepAwake.ts";
import { createTelegramPoller, type PollerOptions } from "./TelegramPoller.ts";
import {
  AUTO_START_DELAY_MS,
  createTelegramSupervisor,
  type SupervisorTimers,
} from "./TelegramSupervisor.ts";
import { TelegramThreadApi } from "./TelegramThreadApi.ts";
import { createTelegramWorkflowOutbox, workflowReviewOrigin, type WorkflowNotice } from "./TelegramWorkflowOutbox.ts";

// ADR-103. The Telegram bot inbox. Start and stop run when the owner asks. ADR-105: when the owner turned on `autoStart`
// (off by default), the supervisor starts the bot after the boot and keeps it up until Pause. The token is write-only:
// the secret store keeps it, and no status, log or error holds it.

const TOKEN_SECRET = "telegram-bot-token";
const BAD_TOKEN = "That does not look like a Telegram bot token. Copy it again from @BotFather.";
const NO_TOKEN = "Save the bot token first.";
const PAIR_NEEDED = "Pick a provider and a model together, or neither.";
const NO_PROJECT = "That project does not exist.";
const NO_MODEL = "That model is not available. Pick an enabled provider and a listed model.";
const SCRATCH_LABEL = "Scratch folder";
const DEFAULT_MODEL_LABEL = "Server default";
const ID_MAX = 256;

export class TelegramInbox extends Context.Service<
  TelegramInbox,
  {
    readonly status: Effect.Effect<TelegramStatus, TelegramInboxError>;
    readonly act: (input: TelegramActionInput) => Effect.Effect<TelegramStatus, TelegramInboxError>;
    readonly enqueueWorkflowNotice?: (notice: WorkflowNotice) => Effect.Effect<void, TelegramInboxError>;
  }
>()("orbit/telegram/TelegramInbox") {}

type InboxOptions = Partial<Omit<PollerOptions, "dir">> & {
  /** Tests only. */
  readonly autoStartDelayMs?: number;
  readonly timers?: SupervisorTimers;
  readonly keepAwakeSpawner?: KeepAwakeSpawner;
  readonly openAtLogin?: OpenAtLogin;
};

// Only our own fixed text and redacted text pass. A secret store error is a fixed text already.
const toError = (cause: unknown) =>
  new TelegramInboxError({
    message: redactSecrets(cause instanceof Error ? cause.message : "The Telegram action failed."),
  });

export const layerWith = (allOptions: InboxOptions = {}) =>
  Layer.effect(
    TelegramInbox,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const secrets = yield* ServerSecretStore;
      const path = yield* Path.Path;
      const api = yield* TelegramThreadApi;
      const context = yield* Effect.context<never>();
      const { autoStartDelayMs, timers, keepAwakeSpawner, openAtLogin: loginItem, ...options } = allOptions;
      // ADR-106. Made once. The path of the app does not change during a run.
      const openAtLogin = loginItem ?? defaultOpenAtLogin();
      const dir = path.join(config.stateDir, "telegram");
      const poller = createTelegramPoller({
        saveDraft: sendComputerCommand,
        threadApi: api,
        log: (line) => Effect.runForkWith(context)(Effect.logInfo(redactSecrets(line))),
        ...options,
        dir,
      });
      const readToken = secrets
        .get(TOKEN_SECRET)
        .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))), Effect.mapError(toError));
      const outbox = createTelegramWorkflowOutbox(dir, options.now);
      const allowed = (chatId: string) => poller.status().allowedChats.some((entry) => entry.chatId === chatId);
      const drainOutbox = Effect.tryPromise({
        try: () => poller.status().state === "running" ? outbox.drain(poller.sendWorkflowNotice, allowed) : Promise.resolve(),
        catch: () => new TelegramInboxError({ message: "The Telegram delivery queue could not be saved." }),
      });
      const scheduledDelivery = yield* periodic("telegram-outbox", "Telegram delivery retries", drainOutbox);
      yield* scheduledDelivery.pipe(
        Effect.ignore({ log: true }),
        Effect.andThen(Effect.sleep("5 seconds")),
        Effect.forever,
        Effect.forkScoped,
      );

      // ADR-105. Keep awake: one `caffeinate` while the bot runs and the owner asked for it.
      let auto = readAutoSettings(dir);
      let paused = false;
      let awake: KeepAwakeHandle | null = null;
      let awakeMissing = false;
      const spawnAwake = keepAwakeSpawner ?? spawnCaffeinate;
      const syncAwake = () => {
        const state = poller.status().state;
        const wanted = auto.keepAwake && !awakeMissing && (state === "running" || state === "starting" || supervisor.isActive());
        if (wanted && awake === null) {
          const handle = spawnAwake(process.pid, () => {
            awakeMissing = true;
            awake = null;
          });
          awake = awakeMissing ? null : handle;
        } else if (!wanted && awake !== null) {
          awake.stop();
          awake = null;
        }
      };
      const startBot = async (token: string) => {
        await poller.start(token);
        syncAwake();
      };
      const supervisor = createTelegramSupervisor({
        status: poller.status,
        retryAfterSec: poller.retryAfterSec,
        start: startBot,
        readToken: () => Effect.runPromiseWith(context)(readToken).then(Option.getOrNull, () => null),
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(timers === undefined ? {} : { timers }),
      });
      const stopBot = Effect.promise(async () => {
        supervisor.halt();
        await poller.stop();
        syncAwake();
      });
      // Scope close ends the poll, the supervisor and the keep awake.
      yield* Effect.addFinalizer(() => stopBot.pipe(Effect.ignore));
      // The boot never waits for Telegram. With `autoStart` on, the supervisor looks for a token after a short delay.
      if (auto.autoStart) supervisor.enable(autoStartDelayMs ?? AUTO_START_DELAY_MS);
      const stop = stopBot;

      const projectLabel = (projectId: string | null) =>
        projectId === null
          ? Effect.succeed(SCRATCH_LABEL)
          : Effect.promise(() => api.resolveProject(projectId).then((project) => project?.name ?? "Missing project", () => "Missing project"));

      const status: Effect.Effect<TelegramStatus, TelegramInboxError> = Effect.gen(function* () {
        const token = yield* readToken;
        const chat = poller.chatSettings();
        return {
          ...poller.status(),
          workflowDelivery: outbox.status(),
          hasToken: Option.isSome(token),
          mode: chat.mode,
          power: chat.power,
          projectId: chat.projectId,
          projectLabel: yield* projectLabel(chat.projectId),
          modelSelection: chat.modelSelection,
          modelLabel: chat.modelSelection?.model ?? DEFAULT_MODEL_LABEL,
          autoStart: auto.autoStart,
          pausedThisSession: paused,
          retryInSec: supervisor.retryInSec(),
          keepAwake: auto.keepAwake,
          keepAwakeNote: auto.keepAwake && awakeMissing ? KEEP_AWAKE_MISSING : null,
          openAtLogin: openAtLogin.status(),
        };
      });

      const refuse = (message: string) => new TelegramInboxError({ message });

      // The server checks the project and the model. The card only offers what exists, but the server never trusts the card.
      const setTarget = (input: Extract<TelegramActionInput, { action: "setTarget" }>): Effect.Effect<void, TelegramInboxError> =>
        Effect.gen(function* () {
          const { projectId, instanceId, model } = input;
          if ((instanceId === null) !== (model === null)) return yield* refuse(PAIR_NEEDED);
          if ((projectId?.length ?? 0) > ID_MAX || (model?.length ?? 0) > ID_MAX) return yield* refuse(NO_MODEL);
          if (projectId !== null) {
            const found = yield* Effect.promise(() => api.resolveProject(projectId).catch(() => null));
            if (found === null) return yield* refuse(NO_PROJECT);
          }
          const selection = instanceId === null || model === null ? null : { instanceId, model };
          if (selection !== null) {
            const listed = yield* Effect.promise(() => api.checkModel(selection).catch(() => false));
            if (!listed) return yield* refuse(NO_MODEL);
          }
          poller.setChatSettings({ ...poller.chatSettings(), projectId, modelSelection: selection });
        });

      const run = (input: TelegramActionInput): Effect.Effect<void, TelegramInboxError> => {
        switch (input.action) {
          case "start":
            return Effect.gen(function* () {
              const token = yield* readToken;
              if (Option.isNone(token)) return yield* refuse(NO_TOKEN);
              paused = false;
              // A failed start leaves the state `error` with a fixed text.
              yield* Effect.promise(() => startBot(token.value));
              // With `autoStart` on, a bot that falls over comes back by itself.
              if (auto.autoStart) supervisor.enable(AUTO_START_DELAY_MS);
            });
          case "stop":
            // Pause: this run of Orbit only. `autoStart` stays as the owner set it.
            return Effect.sync(() => {
              paused = true;
            }).pipe(Effect.andThen(stop));
          case "setAutoStart":
            return Effect.sync(() => {
              auto = { ...auto, autoStart: input.enabled };
              writeAutoSettings(dir, auto);
              if (input.enabled) {
                paused = false;
                supervisor.enable(0);
              } else supervisor.halt();
            });
          case "setKeepAwake":
            return Effect.sync(() => {
              auto = { ...auto, keepAwake: input.enabled };
              writeAutoSettings(dir, auto);
              awakeMissing = false;
              syncAwake();
            });
          case "setOpenAtLogin":
            return Effect.try({ try: () => void openAtLogin.set(input.enabled), catch: toError });
          case "setToken": {
            const token = input.token.trim();
            if (!isTelegramTokenShape(token)) return Effect.fail(refuse(BAD_TOKEN));
            // A new token needs a new start.
            return stop.pipe(
              Effect.andThen(Effect.try({ try: () => outbox.configure(null), catch: toError })),
              Effect.andThen(secrets.set(TOKEN_SECRET, new TextEncoder().encode(token))),
              Effect.andThen(
                Effect.sync(() => {
                  // With `autoStart` on, the new token starts the bot, unless the owner paused it.
                  if (auto.autoStart && !paused) supervisor.enable(0);
                }),
              ),
              Effect.mapError(toError),
            );
          }
          case "clearToken":
            return stop.pipe(Effect.andThen(secrets.remove(TOKEN_SECRET)), Effect.andThen(
              Effect.try({ try: () => outbox.configure(null), catch: toError })),
              Effect.mapError(toError));
          case "allowChat":
            return Effect.try({
              try: () => {
                const problem = poller.allowChat(input.chatId);
                if (problem !== null) throw refuse(problem);
              },
              catch: (cause) => (Schema.is(TelegramInboxError)(cause) ? cause : toError(cause)),
            });
          case "removeChat":
            return Effect.try({
              try: () => {
                poller.removeChat(input.chatId);
                if (outbox.status().destination?.chatId === input.chatId) outbox.configure(null);
              },
              catch: toError,
            });
          case "ignorePending":
            return Effect.sync(() => poller.ignorePending(input.chatId));
          case "setMode":
            return Effect.sync(() => poller.setChatSettings({ ...poller.chatSettings(), mode: input.mode }));
          case "setPower":
            return Effect.sync(() => poller.setChatSettings({ ...poller.chatSettings(), power: input.power }));
          case "setTarget":
            return setTarget(input);
          case "setWorkflowDestination": {
            const destination = input.destination;
            if (destination === null) {
              return Effect.try({ try: () => outbox.configure(null), catch: toError });
            }
            const origin = destination.reviewOrigin.length <= 300 ? workflowReviewOrigin(destination.reviewOrigin) : null;
            if (!origin) return Effect.fail(refuse("Enter the HTTPS origin where you open this Orbit environment."));
            if (!allowed(destination.chatId)) return Effect.fail(refuse("Choose an allowed private Telegram chat."));
            return Effect.try({
              try: () => outbox.configure({ chatId: destination.chatId, reviewOrigin: origin }),
              catch: toError,
            });
          }
          case "retryWorkflowDelivery":
            return Effect.gen(function* () {
              const retrying = yield* Effect.try({ try: () => outbox.retry(input.id), catch: toError });
              if (!retrying) return yield* refuse("This delivery is no longer available to retry.");
              yield* drainOutbox;
            });
        }
      };

      return TelegramInbox.of({
        status,
        act: (input) => run(input).pipe(Effect.andThen(status)),
        enqueueWorkflowNotice: (notice) => Effect.try({
          try: () => outbox.enqueue(notice),
          catch: toError,
        }),
      });
    }),
  );

export const layer = layerWith();
