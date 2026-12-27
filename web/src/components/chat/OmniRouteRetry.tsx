import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type {
  ChatAttachment,
  EnvironmentId,
  OrchestrationMessageContext,
  OrchestrationV2ProviderFailureClass,
  ProjectId,
  RuntimeMode,
  ThreadId,
} from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { newMessageId, newThreadId } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  buildOmniRouteRetry,
  OMNIROUTE_RETRY_NOTE,
  OMNIROUTE_STOPPED_TEXT,
  omniRouteRetryOffer,
  type OmniRouteRetryOffer,
} from "./omniRouteRetry.logic";

// ADR-097. Ask first, never automatic: the row only shows a button. The owner decides.

/** What the row shows. No hooks, so a test can render every state. */
export function OmniRouteRetryRow(props: {
  readonly offer: OmniRouteRetryOffer;
  readonly sending: boolean;
  readonly problem: string | null;
  readonly onRetry: () => void;
  readonly onOpenSettings: () => void;
}) {
  const { offer, sending, problem, onRetry, onOpenSettings } = props;
  if (offer.kind === "none") return null;
  return (
    <div
      className="pointer-events-auto mx-auto flex w-fit max-w-[min(48rem,calc(100%-2rem))] flex-wrap items-center gap-x-3 gap-y-1 pt-2 text-xs text-muted-foreground"
      data-testid="omniroute-retry"
    >
      {offer.kind === "retry" ? (
        <>
          <Button size="xs" variant="outline" disabled={sending} onClick={onRetry}>
            Retry with OmniRoute
          </Button>
          <span>{OMNIROUTE_RETRY_NOTE}</span>
        </>
      ) : (
        <>
          <span>{OMNIROUTE_STOPPED_TEXT}</span>
          <Button size="xs" variant="outline" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </>
      )}
      {problem === null ? null : (
        <span role="alert" className="basis-full text-destructive-foreground">
          {problem}
        </span>
      )}
    </div>
  );
}

export function OmniRouteRetry(props: {
  readonly environmentId: EnvironmentId;
  readonly failure: {
    readonly class: OrchestrationV2ProviderFailureClass;
    readonly code: string | null;
  } | null;
  readonly providerInstanceId: string | null;
  readonly lastUserMessage: {
    readonly text: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly context?: OrchestrationMessageContext | undefined;
  } | null;
  readonly thread: {
    readonly id: ThreadId;
    readonly title: string;
    readonly projectId: ProjectId;
    readonly branch: string | null;
    readonly worktreePath: string | null;
  };
  readonly supportsHandoff: boolean;
  readonly runtimeMode: RuntimeMode;
}) {
  const { environmentId, failure, providerInstanceId, lastUserMessage, thread } = props;
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // The gateway runs on this Mac, so a remote environment never gets the offer.
  const statusQuery = useEnvironmentQuery(
    primaryEnvironmentId === environmentId
      ? serverEnvironment.omniRouteStatus({ environmentId, input: {} })
      : null,
  );
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const status = statusQuery.data;
  const offer = omniRouteRetryOffer({
    failure,
    providerInstanceId,
    omniRoute: { connected: status?.connected ?? false, state: status?.state ?? "stopped" },
    lastUserMessage,
  });

  const retry = async () => {
    if (sending || sent || lastUserMessage === null) return;
    const plan = buildOmniRouteRetry({
      providers,
      message: lastUserMessage,
      thread,
      supportsHandoff: props.supportsHandoff,
      runtimeMode: props.runtimeMode,
      newThreadId: newThreadId(),
      newMessageId: newMessageId(),
      createdAt: new Date().toISOString(),
    });
    if (!plan.ok) {
      setProblem(plan.error);
      return;
    }
    setSending(true);
    setProblem(null);
    const result = await startTurn({ environmentId, input: plan.input });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result as never)) return;
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    // One click sends once. The row stays off until the thread shows a new error.
    setSent(true);
    if (plan.navigateToThreadId !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(environmentId, plan.navigateToThreadId)),
      });
    }
  };

  return (
    <OmniRouteRetryRow
      offer={offer}
      sending={sending || sent}
      problem={problem}
      onRetry={() => void retry()}
      onOpenSettings={() => void navigate({ to: "/settings/providers" })}
    />
  );
}
