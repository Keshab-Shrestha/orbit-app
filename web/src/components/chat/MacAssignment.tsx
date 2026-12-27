import { threadKey } from "@orbit/client-runtime/state/entities";
import { useHiddenThreadKeys, useThreadShell } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { useLayoutEffect } from "react";
import { cancelPendingConfirmation } from "../../orbit/voice/confirmation";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { useWorkerSnapshot } from "../../orbit/overview/useWorkerSnapshot";
import { openActivity } from "../../orbit/overview/activity";
import { useState } from "react";

export function MacAssignment({
  row,
  environmentId,
  manager,
  operate,
}: {
  row: TeamAssignment;
  environmentId: EnvironmentId;
  manager: ThreadId;
  operate: boolean;
}) {
  const navigate = useNavigate();
  const hidden = useHiddenThreadKeys();
  const shell = useThreadShell(
    row.threadId && !row.remote ? { environmentId, threadId: row.threadId } : null,
  );
  const provider = useEnvironmentProviders()
    .get(environmentId)
    ?.find((p) => p.instanceId === shell?.providerInstanceId);
  const control =
    operate &&
    !row.remote &&
    !shell?.archivedAt &&
    !shell?.deletedAt &&
    provider?.driver === "codex" &&
    shell?.goal &&
    shell.goal.status !== "complete"
      ? shell.goal.status === "active"
        ? "Pause"
        : "Resume"
      : null;
  const revision = JSON.stringify([
    environmentId,
    manager,
    row.id,
    row.threadId,
    row.attempt,
    shell?.source.latestRunId,
    operate,
    control,
  ]);
  useLayoutEffect(() => () => cancelPendingConfirmation(), [revision]);
  const review = async (verb: string) => {
    if (!row.threadId || verb !== control)
      return row.name + ". " + row.status + ". " + verb + " unavailable for this assignment.";
    await open(row.threadId);
    return row.name + ". Review " + verb + " goal in the assignment chat. No change yet.";
  };
  const [details, setDetails] = useState(false);
  const access = !row.threadId
    ? "No chat yet"
    : shell && row.replySupported && operate
      ? "Replies enabled"
      : "Read only";
  const source = row.originThread ?? manager;
  const parentAvailable = !hidden.has(threadKey({ environmentId, threadId: source }));
  const canOpen = !!shell && !shell.archivedAt && !shell.deletedAt && !row.remote;

  const state = [
    row.model,
    access,
    row.attemptCount ? "Attempt " + row.attemptCount : null,
    row.recovered ? "Recovered" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const handoff = [
    row.origin || (row.originThread ? "From originating chat" : "From manager"),
    row.delivery,
    row.startedAt ? "Started " + new Date(row.startedAt).toLocaleString() : null,
    shell?.branch ? "Branch " + shell.branch : null,
    shell?.worktreePath ? "Separate worktree" : null,
    row.title,
    row.name,
    row.queueNote ?? row.status,
    row.prerequisites?.length ? "After " + row.prerequisites.join(", ") : null,
    ...(row.history ?? []),
    row.result && "Result returned · verification separate",
  ]
    .filter(Boolean)
    .join(". ");
  const open = async (threadId: ThreadId) => {
    if (hidden.has(threadKey({ environmentId, threadId }))) return "Conversation unavailable";
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    return "Opened conversation";
  };
  useVoiceTarget(
    JSON.stringify([environmentId, manager, row.id, row.attempt, row.threadId, access, details]),
  );
  useVoiceActions([
    ...["Pause", "Resume"].map((verb) => ({
      phrases: [verb.toLowerCase() + " this assignment", verb.toLowerCase() + " " + row.title],
      run: () => review(verb),
    })),
    {
      phrases: ["read handoff", "who handed this off", "show handoff"],
      run: () => {
        setDetails(true);
        return handoff + ". " + state;
      },
    },
    {
      phrases: ["hide handoff"],
      run: () => {
        setDetails(false);
        return "Handoff closed";
      },
    },
    { phrases: ["show the parent chat", "open parent chat"], run: () => open(source) },
    {
      phrases: ["open assignment chat", "open this decision"],
      run: () =>
        canOpen && row.threadId ? open(row.threadId) : "No local assignment chat available",
    },
    { phrases: ["read the returned result"], run: () => row.result || "No result recorded" },
  ]);
  return (
    <div className="space-y-1 text-xs">
      <p className="text-muted-foreground">{state}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        <button aria-expanded={details} className="underline" onClick={() => setDetails(!details)}>
          {details ? "Hide handoff" : "Show handoff"}
        </button>
        <button className="underline" disabled={!parentAvailable} onClick={() => open(source)}>
          Open parent chat
        </button>
        {control && (
          <button className="underline" onClick={() => review(control)}>
            Review {control.toLowerCase()} goal ↗
          </button>
        )}
        {canOpen && row.threadId && (
          <button className="underline" onClick={() => open(row.threadId!)}>
            {row.needsHelp ? "Open this decision" : "Open assignment chat"}
          </button>
        )}
      </div>
      {details && <p className="break-words">{handoff}</p>}
    </div>
  );
}

export function MacCapacity({
  scheduler,
  environmentId,
  rows,
}: {
  environmentId: EnvironmentId;
  rows: readonly TeamAssignment[];
  scheduler: ReturnType<typeof useWorkerSnapshot> | undefined;
}) {
  const shared = rows.some((r) => r.status === "Queued") ? scheduler : null;
  const local = useWorkerSnapshot(shared ? null : environmentId);
  const snapshot = shared ?? local;
  const slots = snapshot.rows?.find((w) => w.teamCapacity)?.teamCapacity;
  const message =
    snapshot.failed || !slots
      ? "Capacity unavailable"
      : slots.fleet === "offline"
        ? "Slot service offline"
        : [
            slots.used + " / " + slots.limit + " team slots",
            slots.pending ? slots.pending + " pending" : "",
            slots.waiting ? slots.waiting + " queued" : "",
            snapshot.rows?.some((w) => w.id === "fleet-admission" && w.paused)
              ? "New starts paused"
              : "",
          ]
            .filter(Boolean)
            .join(" · ");
  const running = rows.filter((r) => r.active && !r.needsHelp);
  const ready = rows.filter((r) => r.ready);
  const readiness = ready.length ? ready.length + " dependency-ready" : "";
  const explain = () =>
    [
      message,
      running.length
        ? "Active now: " + running.map((r) => r.title).join(", ")
        : "No active branches",
      ...(ready.length
        ? [
            "Dependencies satisfied for " +
              ready.map((r) => r.title).join(", ") +
              ". The scheduler still checks slots and workspace access.",
          ]
        : []),
      ...rows
        .filter((r) => r.queueNote || r.status.startsWith("Waiting"))
        .map((r) => r.title + ". " + (r.queueNote ?? r.status)),
    ].join(". ");
  const show = () => {
    openActivity("internal-workers", environmentId);
    return message;
  };
  useVoiceActions([
    {
      phrases: ["which steps can run together", "what can run together", "read team capacity"],
      run: explain,
    },
    { phrases: ["inspect team capacity"], run: show },
  ]);
  return (
    <button
      type="button"
      className="px-1 pb-2 text-left text-xs text-muted-foreground hover:underline"
      onClick={show}
      title={explain()}
    >
      {[message, readiness].filter(Boolean).join(" · ")} ↗
    </button>
  );
}
