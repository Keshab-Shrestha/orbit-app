import { oneOffAt } from "./calendarModel";
import { VoiceConfirmation } from "../voice/confirmation";
import { activeDialog } from "../voice/voiceDialog";
import { useLayoutEffect, useRef } from "react";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { parseSchedule, formatNextRun, systemTimeZone } from "./schedule";
import { upcoming } from "./Agenda";
import { useState } from "react";
import {
  ProviderInstanceId,
  TrimmedNonEmptyString,
  type EnvironmentId,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  type ScheduledTaskUpsertSchedule,
} from "@orbit/contracts";

import { Button } from "../../components/ui/button";
import { WEEKDAY_LABELS } from "~/components/settings/scheduledTasksSettings.logic";
import { useProjects } from "../../state/entities";
import { Dialog } from "../knowledge/Dialog";
import { SelectBox, TextArea, TextInput } from "../ui/fields";

export interface ScheduleDialogProps {
  readonly open: boolean;
  readonly draft?: {day:string; time:string} | null;
  readonly timeZone?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly onClose: () => void;
  readonly onSave: (input: ScheduledTaskUpsertInput) => Promise<void>;
}

type Kind = "interval" | "fixed_time" | "once";

const labelClass = "text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]";
const errorClass = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]";

function initialKind(task: ScheduledTask | null): Kind {
  if (!task) return "fixed_time";
  if (
    task.schedule.type === "interval" ||
    task.schedule.type === "once" ||
    task.schedule.type === "fixed_time"
  ) {
    return task.schedule.type;
  }
  return "fixed_time";
}

function initialIntervalMinutes(task: ScheduledTask | null): string {
  if (task?.schedule.type === "interval") {
    return String(Math.max(1, Math.round(task.schedule.everyMs / 60_000)));
  }
  return "60";
}

function initialTimeOfDay(task: ScheduledTask | null): string {
  if (task?.schedule.type === "fixed_time") return task.schedule.timeOfDay;
  if (task?.schedule.type === "once") {
    const parsed = new Date(task.schedule.runAt);
    if (!Number.isNaN(parsed.getTime())) {
      return `${String(parsed.getHours()).padStart(2, "0")}:${String(parsed.getMinutes()).padStart(2, "0")}`;
    }
  }
  return "09:00";
}

function initialOnceDate(task: ScheduledTask | null): string {
  if (task?.schedule.type === "once") {
    const parsed = new Date(task.schedule.runAt);
    if (!Number.isNaN(parsed.getTime())) {
      const year = parsed.getFullYear();
      const month = String(parsed.getMonth() + 1).padStart(2, "0");
      const day = String(parsed.getDate()).padStart(2, "0");
      return `${year}-${month}-${day}`;
    }
  }
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000);
  return `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
}

function toIsoWithLocalOffset(date: string, time: string): string | null {
  const local = new Date(`${date}T${time}:00`);
  if (Number.isNaN(local.getTime())) return null;
  const wall = [
    local.getFullYear(),
    local.getMonth() + 1,
    local.getDate(),
    local.getHours(),
    local.getMinutes(),
  ];
  if (wall.join(",") !== [...date.split("-"), ...time.split(":")].map(Number).join(","))
    return null;
  const offsetMin = -local.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${date}T${time}:00${sign}${hh}:${mm}`;
}

export function ScheduleDialog({
  timeZone,
  draft,
  open,
  environmentId,
  task,
  onClose,
  onSave,
}: ScheduleDialogProps) {
  const zone = timeZone ?? systemTimeZone();
  const onceZone = draft ? zone : systemTimeZone();
  const toRunAt = (day: string, time: string) => draft ? oneOffAt(day, time, onceZone) : toIsoWithLocalOffset(day, time);
  const allProjects = useProjects();
  const projects = allProjects.filter((p) => p.environmentId === environmentId);
  const defaultProject =
    projects.find((p) => p.defaultModelSelection !== null) ?? projects[0] ?? null;

  const [title, setTitle] = useState(() => task?.title ?? "");
  const [prompt, setPrompt] = useState(() => task?.prompt ?? "");
  const [kind, setKind] = useState<Kind>(() => draft ? "once" : initialKind(task));
  const [intervalMinutes, setIntervalMinutes] = useState(() => initialIntervalMinutes(task));
  const [timeOfDay, setTimeOfDay] = useState(() => draft?.time ?? initialTimeOfDay(task));
  const [days, setDays] = useState<readonly number[]>(() =>
    task?.schedule.type === "fixed_time" && task.schedule.weekdays?.length
      ? task.schedule.weekdays
      : [0, 1, 2, 3, 4, 5, 6],
  );
  const [enabled, setEnabled] = useState(task?.enabled ?? true);
  const [onceDate, setOnceDate] = useState(() => draft?.day ?? initialOnceDate(task));
  const [projectId, setProjectId] = useState<string>(
    () => task?.projectId ?? defaultProject?.id ?? "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isWebhook = task?.schedule.type === "webhook";

  const submit = async () => {
    const cleanTitle = title.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanTitle) {
      setError("Give this schedule a title.");
      return;
    }
    if (!cleanPrompt) {
      setError("Write the prompt the agent should run.");
      return;
    }
    const chosenProject =
      projects.find((p) => p.id === projectId) ?? (!projectId ? defaultProject : null);
    if (!chosenProject) {
      setError("Add a project first before creating a schedule.");
      return;
    }
    const modelSelection = task?.modelSelection ??
      chosenProject.defaultModelSelection ?? {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "sonnet",
      };

    let schedule: ScheduledTaskUpsertSchedule;
    if (isWebhook && task?.schedule.type === "webhook") {
      schedule = {
        type: "webhook",
        ...(task.schedule.signature ? { signature: task.schedule.signature } : {}),
        ...(task.schedule.dedupe ? { dedupe: task.schedule.dedupe } : {}),
        ...(task.schedule.filters ? { filters: task.schedule.filters } : {}),
      };
    } else if (kind === "interval") {
      const mins = Number(intervalMinutes);
      if (!Number.isFinite(mins) || mins < 1) {
        setError("Interval must be at least 1 minute.");
        return;
      }
      schedule = { type: "interval", everyMs: Math.round(mins) * 60_000 };
    } else if (kind === "fixed_time") {
      if (!days.length) {
        setError("Choose at least one day.");
        return;
      }
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay)) {
        setError("Pick a valid time (HH:MM).");
        return;
      }
      schedule = {
        type: "fixed_time",
        timeOfDay: TrimmedNonEmptyString.make(timeOfDay) as never,
        ...(days.length === 7 ? {} : { weekdays: [...days].sort((a, b) => a - b) }),
      };
    } else {
      const runAt = toRunAt(onceDate, timeOfDay);
      if (!runAt) {
        setError("Pick a valid date and time.");
        return;
      }
      if (draft && Date.parse(runAt) <= Date.now()) {
        setError("Choose a future date and time.");
        return;
      }
      schedule = { type: "once", runAt: TrimmedNonEmptyString.make(runAt) as never };
    }

    setSaving(true);
    setError(null);
    try {
      await onSave({
        ...(task ? { id: task.id, requireExisting: true } : {}),
        title: TrimmedNonEmptyString.make(cleanTitle),
        prompt: TrimmedNonEmptyString.make(cleanPrompt),
        enabled,
        schedule,
        projectId: chosenProject.id as ProjectId,
        ...(task ? { threadId: task.threadId } : {}),
        ...(task?.threadMode ? { threadMode: task.threadMode } : {}),
        workspaceStrategy: task?.workspaceStrategy ?? { type: "root" },
        modelSelection,
        runtimeMode: task?.runtimeMode ?? "full-access",
        interactionMode: task?.interactionMode ?? "default",
      });
      onClose();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the schedule.");
      setSaving(false);
    }
  };

  const preview =
    kind === "fixed_time" &&
    days.length &&
    !isWebhook &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(timeOfDay)
      ? upcoming(
          {
            ...parseSchedule("Every day at " + timeOfDay, zone),
            days,
            time: timeOfDay,
            freq: "weekly",
            advanced: null,
          },
          new Date(),
        )
          .map((at) => formatNextRun(at, zone))
          .join(" · ")
      : "";
  const [gate] = useState(() => new VoiceConfirmation());
  const form = useRef<HTMLFormElement>(null);
  const [review, setReview] = useState(false);
  const scope = projects.find((p) => p.id === projectId) ?? (!projectId ? defaultProject : null);
  const timing = isWebhook
    ? "Webhook"
    : kind === "interval"
      ? "Every " + intervalMinutes + " minutes"
      : kind === "once"
        ? onceDate + " " + timeOfDay + " " + onceZone
        : preview;
  const summary = [
    title,
    scope?.title ?? "No project",
    enabled ? "Enabled" : "Paused",
    timing,
    task?.runtimeMode ?? "full-access",
    prompt,
  ].join(". ");
  const revision = JSON.stringify([
    environmentId,
    task?.id,
    scope?.id,
    scope?.defaultModelSelection,
    title,
    prompt,
    kind,
    days,
    timeOfDay,
    intervalMinutes,
    onceDate,
    zone,
    enabled,
    open,
    saving,
  ]);
  useVoiceTarget(open ? revision : null);
  useLayoutEffect(() => {
    setReview(false);
    return () => gate.cancel();
  }, [revision, gate]);
  const inFront = () => !!form.current && activeDialog()?.contains(form.current);
  useVoiceActions(
    !open || saving
      ? []
      : [
          ...projects.map((project) => ({
            phrases: ["schedule project " + project.title],
            run: () => {
              setProjectId(project.id);
              return "Project " + project.title;
            },
          })),
          {
            phrases: ["start schedule paused"],
            run: () => {
              setEnabled(false);
              return "Draft paused.";
            },
          },
          {
            phrases: ["start schedule enabled"],
            run: () => {
              setEnabled(true);
              return "Draft enabled.";
            },
          },
          { phrases: ["read schedule draft"], run: () => summary },
          {
            phrases: ["save schedule", "review schedule"],
            run: () => {
              if (!inFront() || !scope || !title.trim() || !prompt.trim() || !timing)
                return "Review the project, title, prompt and timing first.";
              gate.request(revision);
              setReview(true);
              return (
                summary +
                ". Say confirm schedule save within thirty seconds or cancel schedule save."
              );
            },
          },
          {
            phrases: ["cancel schedule save"],
            run: () => {
              gate.cancel();
              setReview(false);
              return "Draft kept.";
            },
          },
          {
            phrases: ["confirm schedule save"],
            run: async () => {
              setReview(false);
              if (!gate.consume(revision) || !inFront() || !scope)
                return "Review the schedule again.";
              return (await submit()) ? "Schedule saved." : "Schedule not saved. Check the form.";
            },
          },
          {
            phrases: ["schedule title"],
            prefix: "schedule title",
            run: (value) => {
              if (!value) return "Say schedule title followed by the title.";
              setTitle(value);
              return value;
            },
          },
          {
            phrases: ["schedule prompt"],
            prefix: "schedule prompt",
            run: (value) => {
              if (!value) return "Say schedule prompt followed by instructions.";
              setPrompt(value);
              return "Prompt updated";
            },
          },
          ...(!isWebhook
            ? [
                {
                  phrases: ["schedule for"],
                  prefix: "schedule for",
                  run: (value: string) => {
                    const phrase = value.trim().replace(/[.!?]+$/, "");
                    if (!phrase) return "Say schedule for followed by the timing.";
                    const interval = phrase.match(/^every (\d+) (minutes?|hours?)$/i);
                    if (interval) {
                      const minutes =
                        Number(interval[1]) *
                        (interval[2]?.toLowerCase().startsWith("hour") ? 60 : 1);
                      if (minutes < 1 || !Number.isSafeInteger(minutes * 60000))
                        return "Choose a valid interval.";
                      setKind("interval");
                      setIntervalMinutes(String(minutes));
                      return "Every " + minutes + " minutes. Review before saving.";
                    }
                    const once = phrase.match(
                      /^once (\d{4}-\d{2}-\d{2}) at ((?:[01]\d|2[0-3]):[0-5]\d)$/i,
                    );
                    if (once?.[1] && once[2]) {
                      if (!toRunAt(once[1], once[2]))
                        return "Check the date and time.";
                      setKind("once");
                      setOnceDate(once[1]);
                      setTimeOfDay(once[2]);
                      return "Once on " + once[1] + " at " + once[2] + " in " + onceZone;
                    }
                    const parsed = parseSchedule(phrase, zone);
                    if (
                      parsed.advanced ||
                      !["daily", "weekly", "weekdays"].includes(parsed.freq) ||
                      parsed.tz !== zone
                    )
                      return "Try schedule for every Monday at 09:00 in machine time.";
                    setKind("fixed_time");
                    setTimeOfDay(parsed.time);
                    setDays(
                      parsed.freq === "daily"
                        ? [0, 1, 2, 3, 4, 5, 6]
                        : parsed.freq === "weekdays"
                          ? [1, 2, 3, 4, 5]
                          : parsed.days,
                    );
                    return "Draft updated. Review upcoming dates before saving.";
                  },
                },
              ]
            : []),
          { phrases: ["read schedule preview"], run: () => preview || "No fixed time preview." },
        ],
  );
  return (
    <Dialog open={open} title={task ? "Edit schedule" : "New schedule"} onClose={onClose}>
      <form
        ref={form}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {review && (
          <p role="status" className="rounded-lg border p-2 text-sm break-words">
            Review before saving · {summary}
          </p>
        )}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="sched-title" className={labelClass}>
            Title
          </label>
          <TextInput
            id="sched-title"
            placeholder="Morning AI brief"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="sched-prompt" className={labelClass}>
            Prompt
          </label>
          <TextArea
            id="sched-prompt"
            rows={3}
            placeholder="Summarize overnight PRs and CI status."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </div>

        {projects.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sched-project" className={labelClass}>
              Project
            </label>
            <SelectBox
              id="sched-project"
              value={projectId || defaultProject?.id || ""}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </SelectBox>
          </div>
        ) : null}

        {isWebhook ? (
          <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
            Trigger: Webhook (URL and signature settings stay unchanged).
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <span className={labelClass}>When it runs</span>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "fixed_time", label: "Weekly / daily" },
                  { id: "interval", label: "Interval" },
                  { id: "once", label: "Once" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-speech-action="local"
                  aria-pressed={kind === opt.id}
                  onClick={() => setKind(opt.id)}
                  className={`inline-flex h-7 cursor-pointer items-center rounded-full border px-3 text-[length:var(--orbit-text-body)] ${
                    kind === opt.id
                      ? "border-[var(--orbit-fg-2)] bg-[var(--orbit-surface-3)] text-[var(--orbit-fg)]"
                      : "border-[var(--orbit-border)] text-[var(--orbit-fg-2)] hover:border-[var(--orbit-border-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {kind === "interval" ? (
              <div className="flex items-center gap-2">
                <TextInput
                  aria-label="Interval minutes"
                  type="number"
                  min={1}
                  value={intervalMinutes}
                  onChange={(e) => setIntervalMinutes(e.target.value)}
                  className="w-28"
                />
                <span className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                  minutes
                </span>
              </div>
            ) : kind === "fixed_time" ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <TextInput
                    aria-label="Time of day"
                    type="time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                    className="w-36"
                  />
                  <span className="text-xs text-muted-foreground">
                    {timeZone ?? "Machine time"}
                  </span>
                </div>
                <div role="group" aria-label="Repeat on" className="grid grid-cols-7 gap-1">
                  {WEEKDAY_LABELS.map((name, day) => (
                    <button
                      type="button"
                      key={name}
                      data-speech-action="local"
                      aria-pressed={days.includes(day)}
                      className="min-w-0 rounded-lg border py-2 text-xs aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                      onClick={() =>
                        setDays(days.includes(day) ? days.filter((d) => d !== day) : [...days, day])
                      }
                    >
                      {name}
                    </button>
                  ))}
                </div>
                <div className="flex gap-3 text-xs">
                  <button
                    type="button"
                    className="underline"
                    data-speech-action="local"
                    onClick={() => setDays([0, 1, 2, 3, 4, 5, 6])}
                  >
                    Every day
                  </button>
                  <button
                    type="button"
                    className="underline"
                    data-speech-action="local"
                    onClick={() => setDays([1, 2, 3, 4, 5])}
                  >
                    Weekdays
                  </button>
                  <button
                    type="button"
                    className="underline"
                    data-speech-action="local"
                    onClick={() => setDays([0, 6])}
                  >
                    Weekends
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <TextInput
                  aria-label="Run date"
                  type="date"
                  value={onceDate}
                  onChange={(e) => setOnceDate(e.target.value)}
                  className="w-40"
                />
                <TextInput
                  aria-label="Run time"
                  type="time"
                  value={timeOfDay}
                  onChange={(e) => setTimeOfDay(e.target.value)}
                  className="w-32"
                />
                {draft && <span className={labelClass}>{onceZone}</span>}
              </div>
            )}
          </div>
        )}

        {preview && (
          <p className="rounded-lg bg-muted p-3 text-xs">
            Next three times · {zone}
            <br />
            {preview}
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            data-speech-action="local"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Enable schedule on save
        </label>
        {error ? (
          <p role="alert" className={errorClass}>
            {error}
          </p>
        ) : null}

        <div className="mt-1 flex items-center justify-end gap-2">
          <Button type="button" size="orbit" variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" size="orbit" disabled={saving}>
            {saving ? "Saving…" : task ? "Save changes" : "Create schedule"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
