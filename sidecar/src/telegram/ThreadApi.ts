import type { OrchestrationV2ProviderTurnTokenUsage, ServerProviderModel, TelegramModelRef, TelegramPower } from "@orbit/contracts";

// ADR-104. What the Telegram chat needs from Orbit threads. Plain promises: the tests give a fake, the layer gives the real services.
// A method never rejects with text that holds a message. The chat code treats any rejection as one fixed failure.

export interface BeginInput {
  /** `launch` makes a new thread with the message. `send` adds the message to an existing thread. */
  readonly kind: "launch" | "send";
  readonly projectId: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly title: string;
  readonly text: string;
  /** Null for `send`: the thread keeps its model. */
  readonly modelSelection: TelegramModelRef | null;
  /** Same words as the runtime mode of a thread. */
  readonly runtimeMode: TelegramPower;
}

export interface WatchInput {
  readonly projectId: string;
  readonly threadId: string;
  /** The user message of the turn. The run is the one that this message started. */
  readonly messageId: string;
  readonly timeoutMs: number;
}

export interface ApprovalAsk {
  readonly requestId: string;
  readonly prompt: string;
}

/** `unknown`: the run of the message is not there yet. */
export interface TurnView {
  readonly state: "running" | "completed" | "failed" | "interrupted" | "cancelled" | "unknown";
  /** The last assistant text of a completed run. */
  readonly text: string | null;
  /** The provider failure text of a failed run. */
  readonly failure: string | null;
  /** Approval requests that wait for an answer. The same request can show again on the next call. */
  readonly approvals: ReadonlyArray<ApprovalAsk>;
}

export interface ThreadApi {
  /** Null `projectId` is the scratch folder. Null result: the project does not exist. */
  readonly resolveProject: (projectId: string | null) => Promise<{ readonly projectId: string; readonly name: string } | null>;
  readonly defaultModel: () => Promise<TelegramModelRef | null>;
  readonly listProviders: () => Promise<ReadonlyArray<TelegramProvider>>;
  readonly latestUsage: (projectId: string, threadId: string) => Promise<OrchestrationV2ProviderTurnTokenUsage | null>;
  /** True when the instance is enabled and lists the model (a custom model counts). */
  readonly checkModel: (model: TelegramModelRef) => Promise<boolean>;
  /** False when the thread could not start the turn. */
  readonly begin: (input: BeginInput, signal: AbortSignal) => Promise<boolean>;
  readonly watch: (input: WatchInput, signal: AbortSignal) => Promise<TurnView>;
  /** True when a stop was requested. */
  readonly interrupt: (input: { readonly projectId: string; readonly threadId: string; readonly commandId: string }) => Promise<boolean>;
  readonly respond: (input: {
    readonly threadId: string;
    readonly requestId: string;
    readonly commandId: string;
    readonly approve: boolean;
  }) => Promise<boolean>;
}

export interface TelegramProvider {
  readonly instanceId: TelegramModelRef["instanceId"];
  readonly name: string;
  readonly models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "isDefault" | "isLegacy">>;
}
