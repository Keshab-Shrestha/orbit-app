import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { Goal, ThreadId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { Task } from "../api";
import { ConfirmButton } from "../knowledge/controls";
import { ErrorLine, Field, TextInput } from "./controls";
import { StatusDot } from "../ui";
import { goalErrorText, portionState, stopWarning } from "./goalModel";
import { SupervisedProject } from "./SupervisedProject";
import { GoalEvidence } from "./GoalEvidence";
import { useGoals } from "./useGoals";

// ADR-134 (G3). What the owner sees of a goal: the split to decide on, or the progress of the portions, and Stop.
// The goal card and the task drawer of a goal task both show it.

export type GoalBusy = "approve" | "reject" | "stop" | null;

export interface GoalPanelViewProps {
  readonly goal: Goal;
  readonly compactApproved?: boolean;
  readonly tasks: ReadonlyArray<Task>;
  readonly busy: GoalBusy;
  /** The failed call, with a way to run it again. */
  readonly error: { readonly text: string; readonly retry?: () => void } | null;
  readonly onApprove: (index: number) => void;
  readonly approvingIndex?: number | undefined;
  readonly onReject: (reason: string) => void;
  readonly onStop: () => void;
  /** Chats that did not stop after Stop goal. Stays until dismissed. */
  readonly warning?: { readonly text: string; readonly threadIds: ReadonlyArray<string> } | null;
  readonly onOpenChat?: (threadId: string) => void;
  readonly onDismissWarning?: () => void;
}

function PortionList({ goal, tasks, busy, onApprove, approvingIndex }: Pick<GoalPanelViewProps, "goal" | "tasks" | "busy" | "onApprove" | "approvingIndex">) {
  const proposed = goal.status === "proposed";
  return (
    <ol aria-label={proposed ? "Proposed split" : "Portions"} className="orbit-portion-list">
      {goal.portions.map((portion, index) => {
        const pending = proposed && !portion.approved;
        const state = portionState(portion, tasks);
        return (
          <li key={index} className="orbit-portion">
            <span className="orbit-portion__marker" aria-hidden="true">
              {pending ? index + 1 : <CheckIcon size={13} />}
            </span>
            <div className="min-w-0">
              <p className="orbit-portion__title">{portion.title}</p>
              <p className="orbit-portion__owner">{portion.agentName}</p>
              {(portion.instructions.trim() || portion.routingReason) && (
                <details className="orbit-portion__instructions">
                  <summary>Instructions</summary>
                  {portion.routingReason && <p className="text-muted-foreground">{portion.routingReason}</p>}
                  <p>{portion.instructions}</p>
                </details>
              )}
              {pending && goal.portions[0]?.supervision ? null : pending ? (
                <Button size="orbit" variant="default" className="orbit-portion__action"
                  aria-label={`Approve ${portion.title}`} disabled={busy !== null}
                  onClick={() => onApprove(index)}>
                  {busy === "approve" && approvingIndex === index ? "Approving…" : "Approve"}
                </Button>
              ) : (
                <div className="orbit-portion__state"><StatusDot tone={state.tone} label={state.label === "Not started" ? "Approved · Not started" : state.label} /></div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function RejectField({ busy, onReject }: { readonly busy: GoalBusy; readonly onReject: (reason: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  if (!asking) {
    return (
      <Button size="orbit" variant="outline" disabled={busy !== null} onClick={() => setAsking(true)}>
        Reject
      </Button>
    );
  }
  return (
    <form
      className="flex w-full flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onReject(reason.trim());
      }}
    >
      <Field label="Reason (optional)">
        {(id) => <TextInput id={id} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />}
      </Field>
      <Button size="orbit" type="submit" variant="destructive" disabled={busy !== null}>
        {busy === "reject" ? "Rejecting" : "Confirm reject"}
      </Button>
      <Button size="orbit" variant="outline" disabled={busy !== null} onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </form>
  );
}

/** The panel without any call: the caller gives the state and the handlers. */
export function GoalPanelView({ goal, compactApproved = false, tasks, busy, approvingIndex, error, onApprove, onReject, onStop, warning = null, onOpenChat, onDismissWarning }: GoalPanelViewProps) {
  const stopButton = (
    <ConfirmButton label="Stop goal" confirmLabel="Yes, stop goal" disabled={busy !== null} onConfirm={onStop} />
  );
  return (
    <div data-slot="goal-panel" data-goal-status={goal.status} className="flex flex-col gap-2">
      {goal.portions[0]?.supervision && <SupervisedProject goal={goal}/>}
      <GoalEvidence goal={goal}/>
      {goal.status === "planning" ? (
        <>
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">The plan is not ready yet.</p>
          <div className="flex flex-wrap gap-1.5">{stopButton}</div>
        </>
      ) : null}
      {(goal.status === "proposed" || goal.status === "approved") && (
        <>
          {compactApproved && goal.status === "approved" ? (
            <details className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
              <summary className="cursor-pointer py-1 font-medium">Approved split ({goal.portions.length})</summary>
              <PortionList {...{ goal, tasks, busy, approvingIndex, onApprove }} />
            </details>
          ) : <PortionList {...{ goal, tasks, busy, approvingIndex, onApprove }} />}
          <div className="flex flex-wrap items-center gap-1.5">
            {goal.status === "proposed" && !goal.portions.some((portion) => portion.approved) &&
              <RejectField busy={busy} onReject={onReject} />}
            {stopButton}
          </div>
        </>
      )}
      {goal.status === "stopped" ? (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">Stopped by you.</p>
      ) : null}
      {warning ? (
        <div role="alert" data-slot="goal-stop-warning" className="flex flex-col gap-1.5 text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]">
          <p>{warning.text}</p>
          <ul aria-label="Chats that did not stop" className="flex flex-col gap-1">
            {warning.threadIds.map((threadId, index) => (
              <li key={threadId}>
                <Button size="orbit" variant="outline" aria-label={`Open chat ${index + 1}`} onClick={() => onOpenChat?.(threadId)}>
                  Open chat
                </Button>
              </li>
            ))}
          </ul>
          <div>
            <Button size="orbit" variant="ghost" onClick={onDismissWarning}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}
      {error ? <ErrorLine onRetry={error.retry}>{error.text}</ErrorLine> : null}
    </div>
  );
}

/** The panel with the calls to the sidecar. It shows nothing while there is no environment. */
export function GoalPanel({ goal, tasks, compactApproved = false }: Pick<GoalPanelViewProps, "goal" | "tasks" | "compactApproved">) {
  const environmentId = usePrimaryEnvironmentId();
  const { refresh } = useGoals();
  const navigate = useNavigate();
  const [warning, setWarning] = useState<ReturnType<typeof stopWarning>>(null);
  const approve = useAtomCommand(serverEnvironment.approveGoal, { label: "goal approve", reportFailure: false });
  const reject = useAtomCommand(serverEnvironment.rejectGoal, { label: "goal reject", reportFailure: false });
  const stop = useAtomCommand(serverEnvironment.stopGoal, { label: "goal stop", reportFailure: false });
  const [approvingIndex, setApprovingIndex] = useState<number>();
  const [busy, setBusy] = useState<GoalBusy>(null);
  const [error, setError] = useState<GoalPanelViewProps["error"]>(null);
  if (environmentId === null) return null;

  const run = async (kind: Exclude<GoalBusy, null>, call: () => Promise<{ readonly _tag: string }>) => {
    if (busy !== null) return;
    setBusy(kind);
    setError(null);
    const result = await call();
    setBusy(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result as never)) {
        const cause = squashAtomCommandFailure(result as never);
        const stale = typeof cause === "object" && cause !== null && "reason" in cause && cause.reason === "bad_state";
        if (stale) refresh();
        setError({ text: goalErrorText(cause), ...(stale ? {} : { retry: () => void run(kind, call) }) });
      }
      return;
    }
    const failed = (result as { readonly value?: { readonly failedThreads?: ReadonlyArray<string> } }).value?.failedThreads;
    if (kind === "stop") setWarning(stopWarning(failed ?? []));
    refresh();
  };
  const input = { goalTaskId: goal.goalTaskId };

  return (
    <GoalPanelView
      goal={goal}
      compactApproved={compactApproved}
      tasks={tasks}
      busy={busy}
      error={error}
      approvingIndex={approvingIndex}
      onApprove={(index) => {
        setApprovingIndex(index);
        void run("approve", () => approve({ environmentId, input: {
          ...input,
          portion: { index, revision: goal.updatedAt },
        } }));
      }}
      onReject={(reason) => void run("reject", () => reject({ environmentId, input: reason === "" ? input : { ...input, reason } }))}
      onStop={() => void run("stop", () => stop({ environmentId, input }))}
      warning={warning}
      onOpenChat={(threadId) => void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId: threadId as ThreadId } })}
      onDismissWarning={() => setWarning(null)}
    />
  );
}
