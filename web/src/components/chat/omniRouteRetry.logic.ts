import type {
  ChatAttachment,
  MessageId,
  ModelSelection,
  OrchestrationMessageContext,
  OrchestrationV2ProviderFailureClass,
  ProjectId,
  ProviderInstanceId,
  RuntimeMode,
  ServerProvider,
  ThreadId,
} from "@orbit/contracts";
import type { OmniRouteState } from "@orbit/contracts";
import type { StartThreadTurnInput } from "@orbit/client-runtime/operations";

// ADR-097. When a provider fails, Orbit never switches by itself. It offers one click and the owner decides.
// No React here, so a test can check every case.

export const OMNIROUTE_INSTANCE_ID = "omniroute";

export const OMNIROUTE_RETRY_NOTE =
  "This sends your last message to the providers you set up in OmniRoute.";
export const OMNIROUTE_STOPPED_TEXT =
  "OmniRoute is stopped. Start it in Settings > Models > Advanced, then retry.";
export const OMNIROUTE_NO_MODELS_TEXT =
  "OmniRoute lists no models yet. Open its dashboard and add a provider.";

/**
 * Failure classes (failure.ts / OrchestrationV2ProviderFailureClass) where another provider can help:
 * a usage limit or quota, a provider outage or overload, a network problem or a timeout.
 * `permission_error` is a sign-in problem of the failing provider, so the owner signs in instead.
 * `validation_error` and `unknown` are the owner's input or an unknown cause: no offer.
 */
const OFFERED_CLASSES: ReadonlySet<OrchestrationV2ProviderFailureClass> = new Set([
  "usage_limit",
  "provider_error",
  "transport_error",
]);

export type OmniRouteRetryOffer =
  | { readonly kind: "none" }
  | { readonly kind: "retry" }
  | { readonly kind: "start-first" };

export function omniRouteRetryOffer(input: {
  readonly failure: {
    readonly class: OrchestrationV2ProviderFailureClass;
    readonly code?: string | null;
  } | null;
  readonly providerInstanceId: string | null;
  readonly omniRoute: { readonly connected: boolean; readonly state: OmniRouteState };
  readonly lastUserMessage: object | null;
}): OmniRouteRetryOffer {
  const { failure, providerInstanceId, omniRoute, lastUserMessage } = input;
  if (failure === null || lastUserMessage === null) return { kind: "none" };
  if (!OFFERED_CLASSES.has(failure.class)) return { kind: "none" };
  // The failing provider is OmniRoute itself: another OmniRoute call cannot help.
  if (providerInstanceId === OMNIROUTE_INSTANCE_ID) return { kind: "none" };
  if (!omniRoute.connected) return { kind: "none" };
  return omniRoute.state === "running" ? { kind: "retry" } : { kind: "start-first" };
}

/** The first model the `omniroute` instance reports, or null when it lists none. */
export function omniRouteRetryModel(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
): ModelSelection | null {
  const instance = providers.find((provider) => provider.instanceId === OMNIROUTE_INSTANCE_ID);
  const model = instance?.models[0];
  if (instance === undefined || model === undefined) return null;
  return { instanceId: instance.instanceId as ProviderInstanceId, model: model.slug };
}

export type OmniRouteRetryPlan =
  | { readonly ok: false; readonly error: string }
  | {
      readonly ok: true;
      readonly input: StartThreadTurnInput;
      /** Set on the new-thread path: the thread to open after the send. */
      readonly navigateToThreadId: ThreadId | null;
    };

/**
 * Same thread when the thread can hand its history to another provider (`supportsHandoff`).
 * Otherwise a new thread in the same project, with a first line that names the old thread.
 */
export function buildOmniRouteRetry(input: {
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>;
  readonly message: {
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: OrchestrationMessageContext | undefined;
  };
  readonly thread: {
    readonly id: ThreadId;
    readonly title: string;
    readonly projectId: ProjectId;
    readonly branch: string | null;
    readonly worktreePath: string | null;
  };
  readonly supportsHandoff: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly newThreadId: ThreadId;
  readonly newMessageId: MessageId;
  readonly createdAt: string;
}): OmniRouteRetryPlan {
  const modelSelection = omniRouteRetryModel(input.providers);
  if (modelSelection === null) return { ok: false, error: OMNIROUTE_NO_MODELS_TEXT };
  const { message, thread } = input;
  const base = {
    runtimeMode: input.runtimeMode,
    interactionMode: "default" as const,
    modelSelection,
  };
  if (input.supportsHandoff) {
    return {
      ok: true,
      navigateToThreadId: null,
      input: {
        threadId: thread.id,
        message: {
          messageId: input.newMessageId,
          role: "user",
          text: message.text,
          attachments: message.attachments,
          ...(message.context === undefined ? {} : { context: message.context }),
        },
        ...base,
      },
    };
  }
  return {
    ok: true,
    navigateToThreadId: input.newThreadId,
    input: {
      threadId: input.newThreadId,
      message: {
        messageId: input.newMessageId,
        role: "user",
        text: `Retried from ${thread.title} with OmniRoute\n\n${message.text}`,
        attachments: message.attachments,
        ...(message.context === undefined ? {} : { context: message.context }),
      },
      bootstrap: {
        createThread: {
          projectId: thread.projectId,
          title: thread.title,
          modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: "default",
          branch: thread.branch,
          worktreePath: thread.worktreePath,
          createdAt: input.createdAt,
        },
      },
      ...base,
    },
  };
}
