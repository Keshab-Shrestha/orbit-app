import {Inspect} from "../ui/ReviewPanel";
import {MacDisclosure} from "../ui/MacDisclosure";
import {macDesktop} from "../../lib/macDefaults";
import { RotateCcw } from "lucide-react";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useRef, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { runTaskKindDecision } from "../knowledge/decisionClient";
import { parseStepLabels } from "../workflows/workflowRun";

import { useOrbitApi, type Task, type TaskDetail, type TaskState } from "../api";
import { TASK_CATEGORIES, type TaskCategory } from "@orbit/contracts";
import { CATEGORY_LABELS, categoryOf, withCategory } from "./taskCategory";
import { KeyValue, Mono, Section, StatusDot } from "../ui";
import { ErrorLine, Field, SelectInput, TextArea } from "./controls";
import { Button } from "../../components/ui/button";
import { ago, taskTone } from "./format";
import { Modal } from "./Modal";
import { holdsForSplit, pendingGoalStatus } from "./goalModel";
import { GoalPanel } from "./GoalPanel";
import { TaskFamily } from "./TaskFamily";
import { TaskRatingSection } from "./TaskRatingSection";
import { TaskRunSection } from "./TaskRunSection";
import { useGoals } from "./useGoals";
import { useTaskRunViews } from "./useTaskRunViews";
import type { RatingPatch } from "./taskRating";
import { actionsFor, LANE_LABEL, legalTargets } from "./transitions";

export interface TaskDrawerProps {
  readonly task: Task;
  readonly sourceRunId?: string | undefined;
  readonly detail: TaskDetail | null;
  readonly agentName: string | null;
  /** All tasks and a name lookup, to show the parent and the subtasks. Optional. */
  readonly tasks?: ReadonlyArray<Task>;
  readonly agentNameOf?: (agentId: string) => string;
  readonly now: Date;
  readonly error: string | null;
  readonly onMove: (to: TaskState) => void | Promise<void>;
  readonly onNote: (text: string) => Promise<void>;
  readonly onUndo: (checkpointId: string) => void;
  /** Save the rating and the note in one call. Resolves when saved; rejects with the error shown above. */
  readonly onRate?: (patch: RatingPatch) => Promise<void>;
  readonly onClose: () => void;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

/** Report, log, checkpoints and a note field for one task. */
export function TaskDrawer({
  task,
  sourceRunId,
  detail,
  agentName,
  tasks,
  agentNameOf,
  now,
  error,
  onMove,
  onNote,
  onUndo,
  onRate,
  onClose,
}: TaskDrawerProps) {
  // The report is the final answer of the latest run, until the service keeps a report of its own (ADR-087).
  const runViews = useTaskRunViews();
  const goal = useGoals().goals.find((row) => row.goalTaskId === task.id) ?? null;
  const report = detail?.report ?? runViews.byTask.get(task.id)?.text ?? null;
  const agentReport = (        <Section title="Report">
          {report ? (
            <p className="text-[length:var(--orbit-text-body)] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {report}
            </p>
          ) : (
            <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
              No report yet.
            </p>
          )}
        </Section>

);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const api = useOrbitApi();
  const [kindError, setKindError] = useState<string | null>(null);
  const [savingLabels, setSavingLabels] = useState(false);
  const dueLabel = /^due:\d{4}-\d{2}-\d{2}$/;
  const saveLabels = async (edit: (labels: readonly string[]) => string[]) => {
    if (savingLabels) return;
    setSavingLabels(true);
    setKindError(null);
    try {
      const current = await api.tasks.get(task.id);
      if (!current) setKindError("Task is no longer available.");
      else await api.tasks.update(task.id, { labels: edit(current.labels) });
    } catch (error) {
      setKindError(error instanceof Error ? error.message : String(error));
    }
    setSavingLabels(false);
  };
  const changeKind = (value: string) =>
    void saveLabels(labels => withCategory(labels, value === "" ? null : (value as TaskCategory)));
  // ADR-119. A suggestion only shows; "Use it" saves like the select does.
  const decisionModel = useClientSettings((settings) => settings.decisionModels.task_kind);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestion, setSuggestion] = useState<{ kind: TaskCategory; reason: string } | null>(null);
  const suggest = async () => {
    if (!decisionModel) return;
    setSuggesting(true);
    setSuggestion(null);
    setKindError(null);
    const result = await runTaskKindDecision(
      { title: task.title, detail: task.detail },
      decisionModel,
    );
    setSuggesting(false);
    if (result.ok) setSuggestion({ kind: result.kind, reason: result.reason });
    else setKindError(result.error);
  };
  const pending = pendingGoalStatus(goal);
  const tone = pending ?? taskTone(task.state);
  const workflow = parseStepLabels(task.labels);
  const targets = legalTargets(task.state).filter((target) => !pending || target !== "done");
  const latestRun = runViews.byTask.get(task.id)?.view;
  const reviewing =
    task.state === "needs-you" &&
    (latestRun?.tone === "success" || latestRun?.label === "Earlier run");

  const panel = useRef<HTMLDivElement>(null);
  const actions =
    holdsForSplit(goal) || reviewing
      ? []
      : actionsFor(task.state).filter((a) => targets.includes(a.to));
  const primary = actions[0];
  const taskRevision = JSON.stringify([
    task.id,
    task.state,
    task.title,
    task.detail,
    task.agentId,
    sourceRunId,
    pending,
    reviewing,
  ]);
  useConfirmedAction(
    "task.transition",
    primary ? [primary.id + " this task", primary.id + " selected task"] : [],
    primary
      ? {
          within: panel,
          revision: taskRevision,
          preview: primary.label + " " + task.title + "? Move to " + LANE_LABEL[primary.to] + ".",
          confirm: "task " + primary.id,
          execute: async () => {
            await onMove(primary.to);
            return "Move requested. Check the task state.";
          },
        }
      : null,
  );
  useVoiceActions([
    {
      phrases: ["read selected task", "read task details"],
      run: () =>
        [
          task.title,
          agentName,
          tone.label,
          task.detail,
          primary && "Say " + primary.id + " this task",
        ]
          .filter(Boolean)
          .join(". "),
    },
    { phrases: ["read task report"], run: () => report || "No report yet." },
    ...(!saving
      ? [
          {
            phrases: ["draft task note"],
            prefix: "draft task note",
            run: (value: string) => {
              if (note) return "Finish the current note first.";
              setNote(value);
              return "Note drafted.";
            },
          },
        ]
      : []),
  ]);
  useConfirmedAction(
    "task.note",
    ["save task note"],
    !saving && note.trim()
      ? {
          within: panel,
          revision: JSON.stringify([taskRevision, note]),
          preview: "Add to " + task.title + "? " + note,
          confirm: "task note",
          execute: async () => {
            setSaving(true);
            return (async () => {
              try {
                await onNote(note);
                setNote("");
                return "Note saved.";
              } catch {
                return "Unable to save the note. Draft kept.";
              }
            })().finally(() => {
              setSaving(false);
            });
          },
        }
      : null,
  );
  const submitNote = () => {
    if (note.trim() === "") return;
    setSaving(true);
    onNote(note).then(
      () => {
        setNote("");
        setSaving(false);
      },
      () => setSaving(false),
    );
  };

  return (
    <Modal title="Task" variant="drawer" onClose={onClose}>
          <Inspect area="tasks" id={task.id}/>
      <div ref={panel} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h3 className="text-[length:var(--orbit-text-reading)] leading-snug font-semibold [overflow-wrap:anywhere]">
            {task.title}
          </h3>
          <StatusDot tone={tone.tone} label={tone.label} />
          {task.detail ? (
            <p className="text-[length:var(--orbit-text-body)] leading-5 whitespace-pre-wrap text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">
              {task.detail}
            </p>
          ) : null}
        </div>
        <KeyValue
          items={[
            { key: "Agent", value: agentName ?? "Not assigned" },
            { key: "Updated", value: <Mono>{ago(task.updatedAt, now)}</Mono> },
            { key: "Id", value: <Mono>{task.id}</Mono> },
            ...(workflow
              ? [
                  { key: "Workflow ID", value: <Mono>{workflow.workflowId}</Mono> },
                  { key: "Workflow run", value: <Mono>{workflow.runKey}</Mono> },
                  { key: "Workflow step", value: workflow.step },
                ]
              : []),
          ]}
        />
        {tasks ? (
          <TaskFamily task={task} tasks={tasks} agentNameOf={agentNameOf ?? ((id) => id)} />
        ) : null}
        {goal ? (
          <Section title="Goal">
            <GoalPanel goal={goal} tasks={tasks ?? []} />
          </Section>
        ) : null}
        {macDesktop && task.state === "needs-you" && !holdsForSplit(goal) && (
          <div className="rounded-(--surface-radius) border bg-muted/60 p-3 text-sm leading-relaxed">
            <strong className="block">{reviewing ? "Review the result" : "Permission to start"}</strong>
            {reviewing ? "Approving the work marks this task as done." : "Approve puts this task in the agent’s queue."}
            {!report && !pending && <p className="mt-1 text-muted-foreground">No report is attached. Check the run log and checkpoints for evidence.</p>}
          </div>
        )}
        {macDesktop && agentReport}
        <TaskRunSection
          task={task}
          sourceRunId={sourceRunId}
          agentName={agentName}
          onApproveWork={pending || holdsForSplit(goal) ? undefined : () => onMove("done")}
        />

        {!holdsForSplit(goal) && !reviewing && (
          <div className="flex flex-wrap items-end gap-2">
            {actions.map((action) => (
              <Button
                size="orbit"
                key={action.id}
                variant="default"
                onClick={() => onMove(action.to)}
              >
                {action.label}
              </Button>
            ))}
            {targets.length > 0 ? (
              <Field label="Move to" htmlFor="task-move">
                <SelectInput
                  id="task-move"
                  value=""
                  className="w-40"
                  onChange={(event) =>
                    event.target.value && onMove(event.target.value as TaskState)
                  }
                >
                  <option value="">Choose a lane</option>
                  {targets.map((target) => (
                    <option key={target} value={target}>
                      {LANE_LABEL[target]}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            ) : null}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Kind of work" htmlFor="task-kind">
            <SelectInput
              disabled={savingLabels}
              id="task-kind"
              value={categoryOf(task.labels) ?? ""}
              className="w-40"
              onChange={(event) => changeKind(event.target.value)}
            >
              <option value="">No kind</option>
              {TASK_CATEGORIES.map((kind) => (
                <option key={kind} value={kind}>
                  {CATEGORY_LABELS[kind]}
                </option>
              ))}
            </SelectInput>
          </Field>
          {macDesktop && (
            <Field label="Due date" htmlFor="task-due">
              <input id="task-due" type="date" disabled={savingLabels}
                className="h-8 rounded-lg border border-border bg-background px-2 text-sm"
                value={task.labels.find(label => dueLabel.test(label))?.slice(4) ?? ""}
                onChange={event => {
                  const date = event.currentTarget.value;
                  if (!event.currentTarget.validity.valid || (date && !dueLabel.test("due:"+date))) return;
                  void saveLabels(labels => [
                    ...labels.filter(label => !dueLabel.test(label)),
                    ...(date ? ["due:" + date] : []),
                  ]);
                }}/>
            </Field>
          )}
          {decisionModel ? (
            <Button
              size="orbit"
              variant="outline"
              disabled={suggesting}
              onClick={() => void suggest()}
            >
              {suggesting ? "Suggesting..." : "Suggest"}
            </Button>
          ) : null}
        </div>
        {suggestion ? (
          <div className="flex flex-wrap items-center gap-2 text-[length:var(--orbit-text-body)]">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              Suggested: {CATEGORY_LABELS[suggestion.kind]}. {suggestion.reason}
            </span>
            <Button
              size="orbit"
              variant="default"
              onClick={() => {
                changeKind(suggestion.kind);
                setSuggestion(null);
              }}
            >
              Use it
            </Button>
          </div>
        ) : null}
        {kindError ? <ErrorLine>{kindError}</ErrorLine> : null}
        {error ? <ErrorLine>{error}</ErrorLine> : null}

        {!macDesktop && agentReport}
        {onRate && (!macDesktop || task.state === "done" || report) ? <TaskRatingSection task={task} onRate={onRate} /> : null}

        <MacDisclosure label="Run log">
        <Section title="Log">
          {detail === null || detail.events.length === 0 ? (
            <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
              No log lines.
            </p>
          ) : (
            <ol aria-label="Log lines" className="flex flex-col gap-1">
              {detail.events.map((event) => (
                <li
                  key={event.id}
                  className="flex gap-2 text-[length:var(--orbit-text-caption)] leading-4"
                >
                  <Mono className="shrink-0">{clock(event.at)}</Mono>
                  <span className="min-w-0 font-[family-name:var(--orbit-font-mono)] [overflow-wrap:anywhere]">
                    {event.kind === "note" ? `Note: ${event.text}` : event.text}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Section>

        </MacDisclosure>
        <Section title="Checkpoints">
          {detail === null || detail.checkpoints.length === 0 ? (
            <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-3)]">
              No file was changed.
            </p>
          ) : (
            <ul aria-label="Checkpoints" className="flex flex-col gap-1.5">
              {detail.checkpoints.map((checkpoint) => (
                <li key={checkpoint.id} className="flex items-center gap-2">
                  <Mono className="min-w-0 flex-1 break-all">{checkpoint.path}</Mono>
                  <Mono>{clock(checkpoint.at)}</Mono>
                  {checkpoint.undone ? (
                    <StatusDot tone="idle" label="Restored" />
                  ) : (
                    <Button
                      size="orbit"
                      variant="outline"
                      className="h-6 px-2 text-[length:var(--orbit-text-caption)]"
                      aria-label={`Undo ${checkpoint.path}`}
                      onClick={() => onUndo(checkpoint.id)}
                    >
                      <RotateCcw aria-hidden="true" />
                      Undo
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Note">
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitNote();
            }}
          >
            <TextArea
              aria-label="Note for the agent"
              placeholder="Write a note for the agent"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex justify-end">
              <Button
                size="orbit"
                variant="outline"
                type="submit"
                disabled={note.trim() === "" || saving}
              >
                Add note
              </Button>
            </div>
          </form>
        </Section>
      </div>
    </Modal>
  );
}
