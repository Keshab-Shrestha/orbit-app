import { useState } from "react";
import { AuthOrchestrationOperateScope, type Goal, type EnvironmentId } from "@orbit/contracts";
import { goalProgress } from "@orbit/shared/goalProgress";
import { useEnvironmentScope } from "../../state/session";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useThreadShells, useHiddenThreadKeys } from "../../state/entities";
import { threadKey } from "@orbit/client-runtime/state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { useGoals } from "./useGoals";
import { macDesktop } from "../../lib/macDefaults";

function Verify({ goal, environmentId }: { goal: Goal; environmentId: EnvironmentId }) {
  const { refresh } = useGoals(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const approve = useAtomCommand(serverEnvironment.approveGoal, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const index = goal.portions.findIndex((p) => p.execution?.audit && p.outputs?.length);
  if (
    index < 0 ||
    !canOperate ||
    goal.status !== "approved" ||
    !goal.portions.every((p) => p.dispatchState === "completed" && p.notified)
  )
    return null;
  const check = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    await approve({
      environmentId,
      input: {
        goalTaskId: goal.goalTaskId,
        portion: { index, revision: goal.updatedAt, verifyOutputs: true },
      },
    })
      .then((response) => {
        if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      })
      .catch((cause: unknown) => {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not check outputs. Refresh and try again.",
        );
      })
      .finally(() => {
        refresh();
        setBusy(false);
      });
  };
  return (
    <div>
      <button
        type="button"
        className="font-medium text-foreground underline underline-offset-2"
        onClick={() => void check()}
        disabled={busy}
      >
        {busy ? "Checking files…" : "Recheck saved outputs"}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function GoalEvidence({
  goal,
  environmentId,
  compact = false,
  progress,
}: {
  goal: Goal;
  environmentId?: EnvironmentId | undefined;
  compact?: boolean;
  progress?: ReturnType<typeof goalProgress>;
}) {
  const primary = usePrimaryEnvironmentId();
  if (
    !macDesktop ||
    !goal.portions.length ||
    !goal.portions.every((p) => p.assignmentId) ||
    goal.status !== "approved"
  )
    return null;
  const record = progress ?? goalProgress(goal);
  const checked = goal.portions.find((p) => p.execution?.rechecked)?.execution?.rechecked;
  return (
    <details className="min-w-0 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <summary className="cursor-pointer text-muted-foreground">
        {compact ? "Evidence and checklist" : record.summary}
        {record.invalid > 0 && compact ? " · " + record.invalid + " affected" : ""}
      </summary>
      <div className="mt-1.5 grid gap-1.5">
        <p>
          {record.working} working · {record.remaining} unfinished · {record.awaiting} returned
          without current verification
        </p>
        {record.requirements > 0 && (
          <p>
            {record.satisfied}/{record.requirements} criteria independently reviewed
          </p>
        )}
        {record.rows.map(({ p, label, independentlyReviewed, invalid }, i) => (
          <div key={p.assignmentId}>
            <div className="font-medium">
              #{i + 1} {p.title} · {label}
            </div>
            {p.criteria?.map((c, n) => (
              <p className="text-muted-foreground" key={n}>
                {independentlyReviewed && p.reviewRole !== "review" ? "✓ " : "– "}
                {c}
              </p>
            ))}
            {!!p.execution?.sources?.length && <details className="text-muted-foreground">
              <summary className="cursor-pointer">Source evidence · {p.execution.sources.length} outputs</summary>
              {p.execution.sources.map(s=><div key={s.output} className="mb-1">
                <p>{s.output}{s.partial?" · Partial coverage":""}</p>
                {s.inputs.map(link=><p key={link.path}>{link.inferred?"Likely input":"Input"} · {link.path} · {link.via}</p>)}
              </div>)}
            </details>}
            {!!p.execution?.staleInputs?.length && <p>Changed inputs · {p.execution.staleInputs.join(", ")}</p>}
            {invalid && (
              <p>
                {p.execution?.invalidated?.length
                  ? "Inspect " +
                    p.execution.invalidated.join(", ") +
                    ". Restore the original files or review the change before continuing."
                  : "Review the affected dependency before relying on this result."}
              </p>
            )}
          </div>
        ))}
        {record.checklist.map((c) => (
          <div key={c.name}>
            {c.name} · {c.status}
          </div>
        ))}
        {!!record.duplicates.length && (
          <p>Matching file contents · {record.duplicates.join(", ")}</p>
        )}
        <p>
          {record.audit} · {record.corrections} corrections requested · {record.recovered} returned
          after recovery
        </p>
        {checked && <p role="status">Last file check · {new Date(checked).toLocaleString()}</p>}
        {primary && (!environmentId || environmentId === primary) && (
          <Verify goal={goal} environmentId={primary} />
        )}
      </div>
    </details>
  );
}

function Activity() {
  const primary = usePrimaryEnvironmentId();
  const { goals } = useGoals();
  const threads = useThreadShells();
  const hidden = useHiddenThreadKeys();
  if (!primary) return null;
  const shown = goals.filter(
    (goal) =>
      goal.status === "approved" &&
      goal.portions.some((p) => p.assignmentId) &&
      threads.some(
        (t) =>
          t.environmentId === primary &&
          t.id === goal.managerThreadId &&
          !t.archivedAt &&
          !t.deletedAt &&
          !hidden.has(threadKey({ environmentId: t.environmentId, threadId: t.id })),
      ),
  );
  const ordered = shown.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const active = ordered.filter((g) => g.portions.some((p) => p.dispatchState !== "completed"));
  const recent = ordered.filter((g) => !active.includes(g)).slice(0, 3);
  if (!active.length && !recent.length) return null;
  return (
    <details className="min-w-0 border-t px-1 py-2.5 text-xs">
      <summary className="cursor-pointer font-medium">Team progress · {active.length} open</summary>
      {[...active, ...recent].map((g) => (
        <div key={g.goalTaskId} className="mt-2 grid gap-1">
          <div className="truncate font-medium">
            {threads.find((t) => t.environmentId === primary && t.id === g.managerThreadId)
              ?.title || g.portions[0]?.title}
          </div>
          <GoalEvidence goal={g} />
        </div>
      ))}
    </details>
  );
}
export function GoalActivity() {
  return macDesktop ? <Activity /> : null;
}
