// @effect-diagnostics effectFnOpportunity:off - thin wrappers that turn the Orbit thread services into plain promises.
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
} from "@orbit/contracts";
import { createModelSelection } from "@orbit/shared/model";
import { latestRootProviderFailure } from "@orbit/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { ThreadApi, TurnView } from "./ThreadApi.ts";

// ADR-104. The real thread API of the Telegram chat. It builds on the same services as the scheduled tasks: ThreadLaunchService
// and ThreadManagementService. The calls run with the Effect context that the layer captured.

export class TelegramThreadApi extends Context.Service<TelegramThreadApi, ThreadApi>()("orbit/telegram/TelegramThreadApi") {}

const UNKNOWN_WAIT = Duration.seconds(1);
const RUN_FAILED = "The run failed.";

export const layer = Layer.effect(
  TelegramThreadApi,
  Effect.gen(function* () {
    const launcher = yield* ThreadLaunchService.ThreadLaunchService;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const providers = yield* ProviderRegistry;
    const settings = yield* ServerSettings.ServerSettingsService;
    const context = yield* Effect.context<never>();
    const run = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal): Promise<A> =>
      Effect.runPromiseWith(context)(effect, signal === undefined ? undefined : { signal });

    const resolveProject: ThreadApi["resolveProject"] = (projectId) =>
      projectId === null
        ? run(folders.ensureScratchProject.pipe(Effect.map(({ projectId: id }) => ({ projectId: id as string, name: "Scratch folder" }))))
        : run(
            projects.getById(ProjectId.make(projectId)).pipe(
              Effect.map((found) =>
                Option.isSome(found) && found.value.deletedAt === null
                  ? { projectId: found.value.id as string, name: found.value.title as string }
                  : null,
              ),
            ),
          );

    const defaultModel: ThreadApi["defaultModel"] = () =>
      run(
        settings.getSettings.pipe(
          Effect.map((all) => {
            const chosen = all.defaultModelSelection;
            return chosen === null || chosen === undefined ? null : { instanceId: chosen.instanceId, model: chosen.model };
          }),
        ),
      );

    const checkModel: ThreadApi["checkModel"] = (model) =>
      run(
        providers.getProviders.pipe(
          Effect.map((all) => {
            const provider = all.find((candidate) => candidate.instanceId === model.instanceId);
            return provider !== undefined && provider.enabled && provider.models.some((entry) => entry.slug === model.model);
          }),
        ),
      );

    const listProviders: ThreadApi["listProviders"] = () =>
      run(
        providers.getProviders.pipe(
          Effect.map((all) =>
            all.filter((provider) => provider.enabled && provider.models.length > 0).map((provider) => ({
              instanceId: provider.instanceId,
              name: provider.displayName ?? provider.driver,
              models: provider.models,
            })),
          ),
        ),
      );

    const latestUsage: ThreadApi["latestUsage"] = (projectId, threadId) =>
      run(
        threads.getProjectThreadRecords(
          { projectId: ProjectId.make(projectId), threadId: ThreadId.make(threadId) },
          ["providerTurns"],
        ).pipe(Effect.map(({ providerTurns }) => {
          let latest: Awaited<ReturnType<ThreadApi["latestUsage"]>> = null;
          for (const { tokenUsage } of providerTurns) {
            if (tokenUsage && (latest === null || tokenUsage.updatedAt >= latest.updatedAt)) latest = tokenUsage;
          }
          return latest;
        })),
      );

    const begin: ThreadApi["begin"] = (input, signal) => {
      const projectId = ProjectId.make(input.projectId);
      const threadId = ThreadId.make(input.threadId);
      const commandId = CommandId.make(input.commandId);
      const messageId = MessageId.make(input.messageId);
      if (input.kind === "send") {
        return run(
          threads
            .sendToThread({
              projectId,
              commandId,
              threadId,
              messageId,
              text: input.text,
              attachments: [],
              mode: "queue",
              createdBy: "user",
              creationSource: "server",
            })
            .pipe(Effect.as(true)),
          signal,
        );
      }
      return run(
        launcher
          .launch({
            commandId,
            threadId,
            projectId,
            title: input.title,
            modelSelection: createModelSelection(
              ProviderInstanceId.make(input.modelSelection?.instanceId ?? ""),
              input.modelSelection?.model ?? "",
            ),
            runtimeMode: input.runtimeMode,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            workspaceStrategy: { type: "root" },
            initialMessage: { messageId, text: input.text, attachments: [] },
            createdBy: "user",
            creationSource: "server",
          })
          .pipe(Effect.as(true)),
        signal,
      );
    };

    const watch: ThreadApi["watch"] = (input, signal) =>
      run(
        Effect.gen(function* () {
          const thread = { projectId: ProjectId.make(input.projectId), threadId: ThreadId.make(input.threadId) };
          const { runs } = yield* threads.getProjectThreadRecords(thread, ["runs"]);
          const dispatched = runs.find((candidate) => candidate.userMessageId === MessageId.make(input.messageId));
          if (dispatched === undefined) {
            yield* Effect.sleep(UNKNOWN_WAIT);
            return { state: "unknown", text: null, failure: null, approvals: [] } satisfies TurnView;
          }
          const waited = yield* threads.waitForThread({ ...thread, runId: dispatched.id, timeoutMs: input.timeoutMs });
          const { turnItems, messages, runtimeRequests } = yield* threads.getProjectThreadRecords(thread, [
            "turnItems",
            "messages",
            "runtimeRequests",
          ]);
          const pending = new Set(runtimeRequests.filter((request) => request.status === "pending").map((request) => request.id));
          const approvals = turnItems.flatMap((item) =>
            item.type === "approval_request" && pending.has(item.requestId)
              ? [{ requestId: item.requestId as string, prompt: item.prompt ?? item.reason ?? "" }]
              : [],
          );
          const ended = waited.run;
          if (ended === null || waited.timedOut || !ThreadManagementService.isTerminalRunStatus(ended.status)) {
            return { state: "running", text: null, failure: null, approvals } satisfies TurnView;
          }
          if (ended.status === "completed") {
            let newest: { readonly at: number; readonly text: string } | null = null;
            for (const message of messages) {
              if (message.role !== "assistant" || message.runId !== ended.id || message.streaming) continue;
              const at = DateTime.toEpochMillis(message.createdAt);
              if (newest === null || at >= newest.at) newest = { at, text: message.text };
            }
            return { state: "completed", text: newest?.text ?? null, failure: null, approvals: [] } satisfies TurnView;
          }
          if (ended.status === "failed") {
            const failure = latestRootProviderFailure(ended, turnItems)?.message ?? RUN_FAILED;
            return { state: "failed", text: null, failure, approvals: [] } satisfies TurnView;
          }
          const state = ended.status === "interrupted" ? "interrupted" : "cancelled";
          return { state, text: null, failure: null, approvals: [] } satisfies TurnView;
        }),
        signal,
      );

    const interrupt: ThreadApi["interrupt"] = (input) =>
      run(
        threads
          .interruptThread({
            projectId: ProjectId.make(input.projectId),
            commandId: CommandId.make(input.commandId),
            threadId: ThreadId.make(input.threadId),
          })
          .pipe(Effect.map((result) => result.type === "interrupt_requested")),
      );

    const respond: ThreadApi["respond"] = (input) =>
      run(
        threads
          .dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make(input.commandId),
            threadId: ThreadId.make(input.threadId),
            requestId: RuntimeRequestId.make(input.requestId),
            decision: input.approve ? "accept" : "decline",
          })
          .pipe(Effect.as(true)),
      );

    return TelegramThreadApi.of({ resolveProject, defaultModel, listProviders, latestUsage, checkModel, begin, watch, interrupt, respond });
  }),
);
