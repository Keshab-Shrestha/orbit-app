import { MacDisclosure } from "../ui/MacDisclosure";
import { usePhoneLayout } from "../usePhoneLayout";
import { useContext } from "react";
import { AutomationSearch } from "../automations/AutomationSearch";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { macDesktop } from "../../lib/macDefaults";
import { ScheduleCalendar } from "../automations/ScheduleCalendar";
import { Agenda } from "../automations/Agenda";
import { useVoiceTarget, useVoiceActions } from "../voice/voiceActions";
import { FilterPillGroup } from "~/synara/FilterPillGroup";
import type { ReactNode } from "react";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { CalendarClockIcon, MessageSquareIcon, PencilIcon, PlayIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@orbit/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@orbit/client-runtime/state/runtime";

import { ScheduledRelativeLabel } from "../../components/settings/ScheduledRelativeLabel";
import { scheduleLabel } from "../../components/settings/scheduledTasksSettings.logic";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ScheduleDialog } from "../automations/ScheduleDialog";
import { createdByLabel, STATUS_WORD } from "./scheduledLabels";
import { ConfirmButton, Switch } from "../knowledge/controls";
import { useToast } from "../knowledge/Toast";

import { Card, Chip, EmptyState } from "../ui";
import { DayTrack } from "../../sky/DayTrack";

/** The Schedules tab of Automations: the timed tasks that agents made, from the sidecar (not Orbit's own workflows). */
export function ScheduledPage({
  tabs,
  workflow,
}: { workflow?: ((id: string) => void) | undefined; readonly tabs?: ReactNode } = {}) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) {
    return (
      <section>
        <EmptyState
          title="Not connected"
          description="Orbit has no environment to read schedules from yet."
        />
      </section>
    );
  }
  return <ScheduledList key={environmentId} workflow={workflow} environmentId={environmentId} tabs={tabs} />;
}

function ScheduledList({
  workflow,
  environmentId,
  tabs,
}: {
  workflow?: ((id: string) => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly tabs: ReactNode;
}) {
  const navigate = useNavigate();
  const environment = useEnvironment(environmentId);
  const { show } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{day:string; time:string} | null>(null);
  const [editing, setEditing] = useState<ScheduledTask | "new" | null>(null);
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId),
  );
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled tab upsert",
  });
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled tab toggle",
  });
  const deleteTask = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled tab delete",
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled tab run now",
  });
  const tasks = query.data?.tasks ?? [];
  const [filter, setFilter] = useState("all");
  const shared = useContext(AutomationSearch);
  const [localSearch, setLocalSearch] = useState("");
  const search = shared?.search ?? localSearch;
  const setSearch = shared?.setSearch ?? setLocalSearch;
  useVoiceActions([
    {
      phrases: ["search schedules"],
      prefix: "search schedules",
      run: (value) => {
        setSearch(value);
        return value ? "Searching schedules for " + value : "Showing schedules";
      },
    },
    {
      phrases: ["clear schedule search"],
      run: () => {
        setSearch("");
        setFilter("all");
        return "Showing all schedules";
      },
    },
  ]);
  const visible = tasks.filter(
    (task) =>
      (filter === "all" || (filter === "active") === task.enabled) &&
      task.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const active = tasks.filter((task) => task.enabled).length;
  const timeZone = query.data?.timeZone;

  const saveSchedule = async (input: ScheduledTaskUpsertInput) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      throw new Error("Sign in or grant operate permission to save schedules.");
    }
    const result = await upsertTask({ environmentId, input });
    if (result._tag === "Failure" && isAtomCommandInterrupted(result as never))
      throw new Error("Schedule save interrupted. Refresh before retrying.");
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result as never);
      throw new Error(cause instanceof Error ? cause.message : String(cause));
    }
    if (draft) {
      setFilter("all");
      setSearch("");
    }
  };

  const act = async (
    task: ScheduledTask,
    title: string,
    run: () => Promise<{ readonly _tag: string }>,
  ) => {
    if (busyId !== null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    setBusyId(task.id);
    const result = await run();
    setBusyId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      show({
        text: `${title}: ${cause instanceof Error ? cause.message : String(cause)}`,
        tone: "error",
      });
    }
  };

  const [calendarChoice, setCalendar] = useState<boolean | null>(null);
  const phone = usePhoneLayout();
  const [monthChoice, setMonth] = useState<boolean | null>(null);
  const month = macDesktop && (monthChoice ?? !phone);
  const calendar = calendarChoice ?? (macDesktop || (!phone && active > 0));
  useVoiceActions([
    {
      phrases: ["open calendar", "show automation calendar"],
      run: () => {
        setCalendar(true);
        return "Calendar and schedules";
      },
    },
    {
      phrases: ["toggle calendar"],
      run: () => {
        setCalendar(!calendar);
        return calendar ? "Calendar hidden" : "Calendar shown";
      },
    },
    ...(canOperate && !editing && !busyId
      ? [
          {
            phrases: ["new schedule", "create a schedule"],
            run: () => {
              setEditing("new");
              return "New schedule";
            },
          },
          ...tasks.map((t) => ({
            phrases: ["edit schedule " + t.title],
            run: () => {
              setEditing(t);
              return t.title;
            },
          })),
        ]
      : []),
    ...tasks.map((t) => ({
      phrases: ["read schedule " + t.title],
      run: () =>
        [
          t.title,
          scheduleLabel(t.schedule, timeZone, t.nextRunAt),
          t.enabled ? "Enabled" : "Paused",
          STATUS_WORD[t.lastRunStatus],
          t.lastRunError,
        ]
          .filter(Boolean)
          .join(". "),
    })),
  ]);
  const [targetId, setTargetId] = useState<string | null>(null);
  useVoiceTarget(JSON.stringify([environmentId, targetId, visible.map((t) => t.id)]));
  const target = visible.find((t) => t.id === targetId);
  useVoiceActions(
    editing
      ? []
      : visible.map((task, i) => ({
          phrases: ["select schedule " + (i + 1), "select schedule " + task.title],
          run: () => {
            setTargetId(task.id);
            return (
              task.title +
              ". " +
              (task.enabled ? "Enabled" : "Paused") +
              ". " +
              scheduleLabel(task.schedule, timeZone, task.nextRunAt)
            );
          },
        })),
  );
  useConfirmedAction(
    "schedule.run",
    ["run this schedule now", "run selected schedule"],
    target &&
      canOperate &&
      !busyId &&
      !editing &&
      !target.blockedByPolicy &&
      target.lastRunStatus !== "running" &&
      target.schedule.type !== "webhook"
      ? {
          revision: JSON.stringify([
            environmentId,
            target.id,
            target.updatedAt,
            target.lastRunStatus,
          ]),
          preview:
            "Start " +
            target.title +
            " now on " +
            (environment?.label ?? "the primary machine") +
            "? This can repeat earlier work.",
          confirm: "schedule run",
          execute: async () => {
            if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
              return "Operate permission required.";
            setBusyId(target.id);
            return (async () => {
              const result = await runNow({ environmentId, input: { id: target.id } });
              return result._tag === "Failure"
                ? "Could not verify this run. Check the history."
                : "Run requested for " + target.title;
            })().finally(() => {
              setBusyId(null);
            });
          },
        }
      : null,
  );
  const verb = target?.enabled ? "pause" : "resume";
  useConfirmedAction(
    "schedule.enabled",
    [verb + " this schedule", verb + " schedule"],
    target && canOperate && !busyId && !editing
      ? {
          revision: JSON.stringify([environmentId, target.id, target.updatedAt, target.enabled]),
          preview:
            verb +
            " " +
            target.title +
            " on " +
            (environment?.label ?? "the primary machine") +
            "?",
          confirm: verb + " schedule",
          execute: async () => {
            if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
              return "Operate permission required.";
            const result = await setEnabled({
              environmentId,
              input: { id: target.id, enabled: !target.enabled },
            });
            return result._tag === "Failure"
              ? "Schedule change failed. Check status."
              : target.title + (target.enabled ? " paused." : " enabled.");
          },
        }
      : null,
  );
  const openTask = (id: string) => {
    const item = tasks.find(t => t.id === id);
    if (!item || editing) return;
    setFilter("all");
    setTargetId(id);
    if (canOperate && !busyId) setEditing(item);
    else document.getElementById("scheduled-" + id)?.scrollIntoView({block:"nearest"});
  };
  const needsOperate = canOperate ? undefined : "You need operate permission for this.";

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      {tabs}
      <Button
        size="orbit"
        variant="outline"
        data-speech-action="local"
        aria-pressed={calendar}
        onClick={() => setCalendar(!calendar)}
      >
        Calendar
      </Button>
      <Button
        size="orbit"
        disabled={!canOperate || busyId !== null}
        title={needsOperate}
        onClick={() => setEditing("new")}
      >
        <PlusIcon aria-hidden />
        New schedule
      </Button>
    </div>
  );

  return (
    <section className="mx-auto flex w-full max-w-[1520px] flex-col gap-4 px-3 py-4 sm:px-5" aria-label="Schedules">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Schedules</h2>
          <p className="mt-1 text-xs text-muted-foreground">{environment?.label ?? "Primary"}{timeZone && " · " + timeZone}</p>
        </div>
        {toolbar}
      </div>
      {workflow && <DayTrack tasks={tasks} zone={timeZone} keyword={search} isReady={!!query.data || query.error !== null} onSchedule={openTask} onWorkflow={workflow} />}
      {calendar && workflow && macDesktop && <div className="flex gap-1" role="group" aria-label="Schedule view">
        <Button size="orbit" variant={month ? "ghost" : "outline"} aria-pressed={!month} onClick={() => setMonth(false)}>Agenda</Button>
        <Button size="orbit" variant={month ? "outline" : "ghost"} aria-pressed={month} onClick={() => setMonth(true)}>Month</Button>
      </div>}
      {calendar && workflow && month && (
        <ScheduleCalendar
          workflow={workflow}
          tasks={tasks}
          keyword={search}
          zone={timeZone}
          failed={query.error !== null}
          pending={!query.data}
          create={canOperate && !busyId && !editing ? (day, time) => {
            setDraft({day, time});
            setEditing("new");
          } : null}
          select={openTask}
        />
      )}
      {calendar && workflow && !month && (
        <Agenda
          workflow={workflow}
          tasks={filter === "paused" ? [] : tasks}
          keyword={search}
          showWorkflows={filter !== "paused"}
          zone={timeZone}
          select={(id) => {
            const item = tasks.find((t) => t.id === id);
            if (!item) return;
            setFilter("all");
            setSearch(item.title);
            if (canOperate && !busyId) setEditing(item);
          }}
        />
      )}
      {query.error !== null ? (
        <EmptyState
          title="Schedules did not load"
          description={query.error}
          action={
            <Button size="orbit" variant="outline" onClick={query.refresh}>
              Try again
            </Button>
          }
        />
      ) : tasks.length === 0 && macDesktop && calendar && workflow ? null : tasks.length === 0 ? (
        <EmptyState
          motif="schedule"
          title="No schedules yet"
          description='Choose New schedule or ask in chat, “Send me the AI news every morning at 9.”'
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <FilterPillGroup
              ariaLabel="Schedule status"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All " + tasks.length },
                { value: "active", label: "Active " + active },
                { value: "paused", label: "Paused " + (tasks.length - active) },
              ]}
            />
            {!shared && <input
              type="search"
              className="min-w-0 rounded-lg border px-3 py-2 text-sm"
              aria-label="Search schedules"
              placeholder="Search schedules…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />}
          </div>
          {!visible.length && <p role="status">No matching schedules.</p>}
          <ul className="flex flex-col gap-3">
            {visible.map((task, index) => (
              <li id={"scheduled-" + task.id} key={task.id}>
                <Card
                  className={
                    "flex flex-col gap-2 " + (targetId === task.id ? "ring-1 ring-primary" : "")
                  }
                  data-scheduled-status={task.lastRunStatus}
                >
                  <button
                    className="self-start text-xs text-muted-foreground hover:underline"
                    data-speech-action="local"
                    aria-pressed={targetId === task.id}
                    onClick={() => setTargetId(task.id)}
                  >
                    {targetId === task.id ? "Selected" : "Select"} schedule {index + 1}
                  </button>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <CalendarClockIcon
                      aria-hidden
                      className="size-4 shrink-0 text-[var(--orbit-fg-2)]"
                    />
                    <h3 className="min-w-0 flex-1 break-words text-[length:var(--orbit-text-body)] font-semibold">
                      {task.title}
                    </h3>

                    <Switch
                      checked={task.enabled}
                      label={task.enabled ? "On" : "Paused"}
                      disabled={!canOperate || busyId !== null}
                      title={needsOperate}
                      onChange={(enabled) =>
                        void act(task, "Could not update the task", () =>
                          setEnabled({ environmentId, input: { id: task.id, enabled } }),
                        )
                      }
                    />
                  </div>
                  <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                    {scheduleLabel(task.schedule, timeZone, task.nextRunAt)}
                    {task.blockedByPolicy !== undefined ? (
                      ` · ${task.blockedByPolicy}`
                    ) : task.enabled && task.nextRunAt !== null ? (
                      <>
                        {" · next "}
                        <ScheduledRelativeLabel value={task.nextRunAt} />
                      </>
                    ) : null}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Chip>{STATUS_WORD[task.lastRunStatus]}</Chip>
                    {createdByLabel(task.createdBy) !== null ? (
                      <Chip>{createdByLabel(task.createdBy)}</Chip>
                    ) : null}
                    {task.runCount > 0 ? (
                      <Chip>{`${task.runCount} ${task.runCount === 1 ? "run" : "runs"}`}</Chip>
                    ) : null}
                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      {task.threadId ? (
                        <Button
                          size="orbit"
                          variant="outline"
                          onClick={() =>
                            void navigate({
                              to: "/$environmentId/$threadId",
                              params: {
                                environmentId,
                                threadId: task.threadId as NonNullable<typeof task.threadId>,
                              },
                            })
                          }
                        >
                          <MessageSquareIcon aria-hidden />
                          Open chat
                        </Button>
                      ) : null}
                      {task.schedule.type === "webhook" ? null : (
                        <Button
                          size="orbit"
                          variant="outline"
                          disabled={
                            !canOperate ||
                            busyId !== null ||
                            Boolean(task.blockedByPolicy) ||
                            task.lastRunStatus === "running"
                          }
                          title={needsOperate}
                          onClick={() =>
                            void act(task, "Could not run the task", () =>
                              runNow({ environmentId, input: { id: task.id } }),
                            )
                          }
                        >
                          <PlayIcon aria-hidden />
                          Run now
                        </Button>
                      )}
                      <Button
                        size="orbit"
                        variant="outline"
                        disabled={!canOperate || busyId !== null}
                        title={needsOperate}
                        onClick={() => setEditing(task)}
                      >
                        <PencilIcon aria-hidden />
                        Edit
                      </Button>
                      <MacDisclosure label="More">
                      <ConfirmButton
                        label="Delete"
                        confirmLabel="Delete for good"
                        disabled={!canOperate || busyId !== null}
                        title={needsOperate}
                        onConfirm={() =>
                          void act(task, "Could not delete the schedule", () =>
                            deleteTask({ environmentId, input: { id: task.id } }),
                          )
                        }
                      />
                      </MacDisclosure>
                    </div>
                  </div>
                  {task.lastRunStatus === "failed" && task.lastRunError ? (
                    <p
                      role="alert"
                      className="break-words text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]"
                    >
                      {task.lastRunError}
                    </p>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}
      {editing !== null ? (
        <ScheduleDialog
          timeZone={timeZone}
          key={editing === "new" ? "new" : editing.id}
          open
          environmentId={environmentId}
          task={editing === "new" ? null : editing}
          draft={editing === "new" ? draft : null}
          onClose={() => { setDraft(null); setEditing(null); }}
          onSave={saveSchedule}
        />
      ) : null}
    </section>
  );
}
