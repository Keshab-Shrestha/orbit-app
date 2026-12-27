import { runUiTask } from "~/lib/runUiTask";
import type { EnvironmentThreadShell, ThreadStructure } from "@orbit/client-runtime/state/shell";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { SessionPhase } from "../../types";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type MessageId,
  type ScopedThreadRef,
  type ThreadId,
  type RunId,
} from "@orbit/contracts";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@orbit/client-runtime/state/runtime";
import { useRef } from "react";
import type { HistoryActions } from "./MessageHistory";
import { findRevertCheckpoint } from "../../session-logic";
import { type ChatMessage } from "../../types";
import { newThreadId } from "~/lib/utils";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useComposerDraftStore } from "../../composerDraftStore";
import { threadEnvironment } from "../../state/threads";
import { waitForThreadShell } from "../../state/entities";
import { openRevertConfirm } from "./ChatOverlayHosts";
import { assetEnvironment } from "../../state/assets";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { prepareMessageDraft, rewindToMessage } from "./chatViewSend";
import { makeThreadErrorSetter } from "../ChatView.logic";
interface TimelineRewindInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadRef: ScopedThreadRef;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly serverProjection: ThreadStructure | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly timelineMessages: ReadonlyArray<ChatMessage>;
  readonly phase: SessionPhase;
  readonly isSendBusy: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly supportsConversationRollback: boolean;
  readonly hasOlder: boolean;
  readonly availableRevertTurnCounts: ReadonlySet<number>;
  readonly activeEnvironmentUnavailable: boolean;
  readonly activeEnvironmentUnavailableLabel: string | null;
  readonly promptRef: { current: string };
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

/**
 * Going back in a thread's timeline: reverting to an earlier turn (restoring that message into
 * the composer) and forking a new thread from a run.
 */
export function useTimelineRewind(input: TimelineRewindInput) {
  const {
    environmentId,
    routeThreadRef,
    routeThreadKey,
    currentRouteThreadKeyRef,
    serverProjection,
    activeThread,
    timelineMessages,
    phase,
    isSendBusy,
    isRevertingCheckpoint,
    supportsConversationRollback,
    activeEnvironmentUnavailable,
    activeEnvironmentUnavailableLabel,
    promptRef,
    composerRef,
    composerDraftTarget,
    setThreadError,
  } = input;
  const navigate = useNavigate();
  const createThread = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const forking = useRef(false);
  const pending = useRef<{
    message: ChatMessage;
    key: string;
    checkpoint?: string | undefined;
    head?: RunId | undefined;
  } | null>(null);
  const head = serverProjection?.runs.reduce<(typeof serverProjection.runs)[number] | undefined>(
    (best, r) => (r.status !== "rolled_back" && (!best || best.ordinal < r.ordinal) ? r : best),
    undefined,
  )?.id;
  const createAttachmentAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });

  const revertThreadCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  const forkThreadFromRun = useAtomCommand(threadEnvironment.forkFromRun, {
    reportFailure: false,
  });

  const onRevertToTurnCount = async (
    turnCount: number,
    messageId: MessageId,
    restoreFiles?: boolean,
    selected?: ChatMessage,
  ) => {
    if (
      currentRouteThreadKeyRef.current !== routeThreadKey ||
      !activeThread ||
      isRevertingCheckpoint ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const checkpoint = findRevertCheckpoint(serverProjection?.checkpoints ?? [], turnCount);
    const request = pending.current;
    if (
      restoreFiles !== undefined &&
      (!request ||
        request.message.id !== messageId ||
        request.key !== routeThreadKey ||
        request.checkpoint !== checkpoint?.id ||
        request.head !== head ||
        !input.availableRevertTurnCounts.has(turnCount))
    ) {
      setThreadError(activeThread.id, "The chat changed. Select the message again.");
      return;
    }
    const message =
      restoreFiles !== undefined
        ? request?.message
        : (selected ?? timelineMessages.find((m) => m.id === messageId));
    if (!message || message.role === "system") return;

    if (!supportsConversationRollback) {
      setThreadError(
        activeThread.id,
        "This provider does not support reverting conversation history. Start a new thread instead.",
      );
      return;
    }
    if (activeEnvironmentUnavailable) {
      setThreadError(
        activeThread.id,
        `Reconnect ${activeEnvironmentUnavailableLabel ?? "the environment"} before reverting checkpoints.`,
      );
      return;
    }
    if (
      phase === "running" ||
      phase === "connecting" ||
      isSendBusy ||
      serverProjection?.runs.some((r) => r.status === "queued" || r.status === "waiting")
    ) {
      setThreadError(activeThread.id, "Interrupt the current turn before reverting checkpoints.");
      return;
    }
    if (restoreFiles === undefined) {
      pending.current = { message, key: routeThreadKey, checkpoint: checkpoint?.id, head };
      openRevertConfirm(routeThreadKey, {
        turnCount,
        messageId,
        afterReply: message.role === "assistant",
      });
      return;
    }

    pending.current = null;
    useComposerDraftStore.setState((store) => ({
      rewindingThreadKeys: new Set(store.rewindingThreadKeys).add(routeThreadKey),
    }));
    setThreadError(activeThread.id, null);
    const rewind = await rewindToMessage({
      message,
      environmentId,
      routeThreadRef,
      threadId: activeThread.id,
      turnCount,
      restoreFiles,
      // Keep the live checkpoint identity when command context refetches a bounded window.
      checkpoint,
      draftTarget: composerDraftTarget,
      composerHasPendingAttachments: composerRef.current?.hasPendingAttachments() === true,
      createAssetUrl: createAttachmentAssetUrl,
      revertThreadCheckpoint,
    });
    useComposerDraftStore.setState((store) => {
      const remaining = new Set(store.rewindingThreadKeys);
      remaining.delete(routeThreadKey);
      return { rewindingThreadKeys: remaining };
    });
    if (rewind.error !== null) {
      setThreadError(activeThread.id, rewind.error);
      return;
    }
    if (message.role === "user" && currentRouteThreadKeyRef.current === routeThreadKey) {
      const nextPrompt = rewind.prompt;
      promptRef.current = nextPrompt;
      composerRef.current?.resetCursorState({ prompt: nextPrompt, cursor: nextPrompt.length });
      requestAnimationFrame(() => {
        if (currentRouteThreadKeyRef.current === routeThreadKey) composerRef.current?.focusAtEnd();
      });
    }
  };
  const onRevertToTurnCountStable = useStableCallback(onRevertToTurnCount);
  const onConfirmRevert = (turnCount: number, messageId: MessageId, restoreFiles: boolean) => {
    void onRevertToTurnCount(turnCount, messageId, restoreFiles);
  };
  const onConfirmRevertStable = useStableCallback(onConfirmRevert);

  const onForkFromRun = async (input: {
    readonly sourceThreadId: ThreadId;
    readonly runId: RunId | null;
    readonly prompt?: ChatMessage | undefined;
  }) => {
    if (
      !activeThread ||
      !serverProjection ||
      activeEnvironmentUnavailable ||
      forking.current ||
      isRevertingCheckpoint ||
      currentRouteThreadKeyRef.current !== routeThreadKey ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    forking.current = true;
    await runUiTask(async () => {
      setThreadError(activeThread.id, null);
      const targetThreadId = newThreadId();
      const targetThreadRef = scopeThreadRef(environmentId, targetThreadId);
      const restore = input.prompt
        ? await prepareMessageDraft({
            message: input.prompt,
            environmentId,
            draftTarget: targetThreadRef,
            createAssetUrl: createAttachmentAssetUrl,
          })
        : null;
      if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
      const { projectId, modelSelection, runtimeMode, interactionMode, branch, worktreePath } =
        serverProjection.thread;
      const title = (activeThread.title.slice(0, 180) + " fork").trim();
      const result =
        input.runId === null
          ? await createThread({
              environmentId,
              input: {
                threadId: targetThreadId,
                projectId,
                title,
                modelSelection,
                runtimeMode,
                interactionMode,
                branch,
                worktreePath,
              },
            })
          : await forkThreadFromRun({
              environmentId,
              input: {
                sourceThreadId: input.sourceThreadId,
                targetThreadId,
                runId: input.runId,
                title,
              },
            });
      if (result._tag === "Failure") {
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setThreadError(
            activeThread.id,
            error instanceof Error ? error.message : "Failed to fork this response.",
          );
        }
        return;
      }
      restore?.();
      const targetThreadReady = await waitForThreadShell(targetThreadRef);
      if (!targetThreadReady) {
        setThreadError(
          activeThread.id,
          "The fork was created, but its thread data did not reach this client. Reconnect and try opening it from the sidebar.",
        );
        return;
      }
      if (currentRouteThreadKeyRef.current !== routeThreadKey) return;
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(targetThreadRef),
      });
    }, (error) => {
      setThreadError(
        activeThread.id,
        error instanceof Error ? error.message : "Could not fork the selected turn.",
      );
    }, () => {
      forking.current = false;
    });
  };
  const onForkFromRunStable = useStableCallback(onForkFromRun);
  const onRevertTimelineTurn = (targetTurnCount: number, messageId: MessageId) => {
    void onRevertToTurnCountStable(targetTurnCount, messageId);
  };
  const onRevertTimelineTurnStable = useStableCallback(onRevertTimelineTurn);
  const actions: HistoryActions = (message, source) => {
    const thread = serverProjection?.thread;
    const user = message.role === "user";
    const inherited = !!source && source !== thread?.id;
    const runs =
      serverProjection?.runs.filter(
        (r) => r.status !== "rolled_back" && r.threadId === thread?.id,
      ) ?? [];
    const run = runs.find((r) => r.id === message.runId);
    const settled = (s: string) => ["completed", "cancelled", "interrupted", "failed"].includes(s);
    const previous =
      run && user
        ? runs.reduce<typeof run | undefined>(
            (prev, r) =>
              r.ordinal < run.ordinal && (!prev || r.ordinal > prev.ordinal) ? r : prev,
            undefined,
          )
        : undefined;
    const gap =
      user &&
      run &&
      run.ordinal - (previous?.ordinal ?? 0) - 1 >
        (serverProjection?.runs.filter(
          (r) =>
            r.status === "rolled_back" &&
            r.ordinal < run.ordinal &&
            r.ordinal > (previous?.ordinal ?? 0),
        ).length ?? 0);
    const first = user && !previous && !input.hasOlder;
    const parent = first && thread?.forkedFrom?.type === "run" ? thread.forkedFrom : undefined;
    const target = user ? (previous?.ordinal ?? 0) : (run?.ordinal ?? 0);
    const forkRun = user ? (previous?.id ?? parent?.runId ?? null) : message.runId;
    const origin = parent?.threadId ?? source ?? thread?.id;
    const unavailable =
      !thread || !activeThread || activeEnvironmentUnavailable
        ? "Reconnect to use chat history."
        : isRevertingCheckpoint
          ? "A rewind is already in progress."
          : inherited && user
            ? "Fork from the preceding reply in the original chat."
            : !inherited && (!run || (user && run.userMessageId !== message.id))
              ? "This message is not the start or end of a saved turn."
              : gap || (user && !previous && input.hasOlder)
                ? "Load earlier messages to find the previous turn."
                : user && first && thread.forkedFrom && !parent
                  ? "Open the parent chat to fork before this turn."
                  : (previous && !settled(previous.status)) ||
                      (!user && run && !settled(run.status))
                    ? "Wait for the turn to finish."
                    : "";
    const rewindReason =
      unavailable ||
      (inherited
        ? "Open the original chat to rewind inherited history."
        : phase === "running" ||
            phase === "connecting" ||
            isSendBusy ||
            runs.some((r) => !settled(r.status))
          ? "Finish or stop pending turns before rewinding."
          : !user && !runs.some((r) => r.ordinal > target)
            ? "This is already the latest reply."
            : !supportsConversationRollback
              ? "This provider cannot rewind in place. Fork instead."
              : !input.availableRevertTurnCounts.has(target) ||
                  !findRevertCheckpoint(serverProjection?.checkpoints ?? [], target)
                ? "No compatible checkpoint here. Fork to continue in a new chat."
                : "");
    return {
      forkReason: unavailable,
      rewindReason,
      fork: async () => {
        if (!unavailable && origin)
          await onForkFromRunStable({
            sourceThreadId: origin,
            runId: forkRun,
            prompt: user ? message : undefined,
          });
      },
      rewind: () => {
        if (!rewindReason) void onRevertToTurnCountStable(target, message.id, undefined, message);
      },
    };
  };
  const historyActions = useStableCallback(actions);
  return {
    historyActions,
    onConfirmRevertStable,
    onForkFromRunStable,
    onRevertTimelineTurnStable,
  };
}
