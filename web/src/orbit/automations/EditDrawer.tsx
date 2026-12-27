import { SETTINGS_CARD } from "../../synara/panelStyles";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { Agent, WorkflowStep } from "../api";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { IconButton } from "../ui";
import { SelectBox, TextArea, TextInput } from "../ui/fields";
import {
  addStep,
  canAddStep,
  draftFromWorkflow,
  hasErrors,
  moveStep,
  removeStep,
  toggleWait,
  validateDraft,
  waitModeOf,
  withWaitMode,
  type Draft,
  type TriggerKind,
  type WaitMode,
} from "./editorModel";
import { MAX_STEPS } from "./geometry";
import { SchedulePicker } from "./SchedulePicker";
import type { Workflow } from "../api";

const KINDS: ReadonlyArray<{ readonly id: TriggerKind; readonly label: string }> = [
  { id: "schedule", label: "On a timer" },
  { id: "event", label: "When something happens" },
  { id: "manual", label: "By hand" },
];

const WAIT_MODES: ReadonlyArray<{ readonly id: WaitMode; readonly label: string }> = [
  { id: "previous", label: "The step before it" },
  { id: "none", label: "Nothing: start at once" },
  { id: "list", label: "These steps" },
];

const labelClass = "text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]";
const errorClass = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]";

export interface EditDrawerProps {
  readonly workflow: Workflow;
  readonly agents: ReadonlyArray<Agent>;
  readonly onSave: (draft: Draft) => Promise<void>;
  readonly onClose: () => void;
}

/** Side drawer: name, trigger and the list of steps. Save writes them all at once. */
export function EditDrawer({ workflow, agents, onSave, onClose }: EditDrawerProps) {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter((project) => project.archivedAt == null && (environmentId === null || project.environmentId === environmentId));
  const [draft, setDraft] = useState<Draft>(() => draftFromWorkflow(workflow));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => nameRef.current?.focus(), []);
  // Rule A of ADR-114: steps that run at the same time need agents without folder grants.
  const hasFolders = new Map(agents.map((agent) => [agent.id, agent.folderGrants.length > 0] as const));
  const errors = tried ? validateDraft(draft, hasFolders) : { steps: {} };
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const patchStep = (id: string, next: Partial<WorkflowStep>) =>
    patch({ steps: draft.steps.map((step) => (step.id === id ? { ...step, ...next } : step)) });

  const save = async () => {
    setTried(true);
    if (hasErrors(validateDraft(draft, hasFolders))) return;
    setSaving(true);
    setFailure(null);
    try {
      await onSave(draft);
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "Could not save.");
      setSaving(false);
    }
  };

  return (
    <aside
      aria-label="Edit workflow"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex h-full w-[clamp(360px,26vw,440px)] [--orbit-text-caption:max(12px,0.8rem)] [--orbit-text-body:max(13px,0.875rem)] shrink-0 flex-col @max-[60rem]/automation:w-full border-l border-[var(--orbit-border)] bg-[var(--orbit-bg)]"
    >
      <header className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
        <h2 className="text-[length:var(--orbit-text-reading)] font-semibold">Edit workflow</h2>
        <IconButton label="Close editor" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </header>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="auto-name" className={labelClass}>
              Name
            </label>
            <input
              className="-mx-2 w-full rounded-md bg-transparent px-2 py-1 text-2xl font-normal tracking-tight text-foreground outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring"
              id="auto-name"
              ref={nameRef}
              value={draft.name}
              aria-invalid={errors.name !== undefined}
              onChange={(event) => patch({ name: event.target.value })}
            />
            {errors.name ? <p className={errorClass}>{errors.name}</p> : null}
          </div>

          <fieldset className={cn(SETTINGS_CARD, "flex min-w-0 flex-col gap-2 p-3")}>
            <legend className={cn(labelClass, "mb-1.5")}>Trigger</legend>
            <div role="radiogroup" aria-label="Trigger kind" className="flex flex-wrap gap-1.5">
              {KINDS.map((kind) => (
                <button
                  key={kind.id}
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === kind.id}
                  onClick={() => patch({ kind: kind.id })}
                  className={cn(
                    "inline-flex min-h-7 cursor-pointer items-center rounded-md px-2 text-ui-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    draft.kind === kind.id
                      ? "bg-[var(--color-background-button-secondary)] text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {kind.label}
                </button>
              ))}
            </div>
            {draft.kind === "schedule" ? (
              <>
                <span className={cn(labelClass, "mt-1")}>When it runs</span>
                <SchedulePicker value={draft.schedule} invalid={errors.schedule !== undefined} onChange={(schedule) => patch({ schedule })} />
                {errors.schedule ? <p className={errorClass}>{errors.schedule}</p> : null}
              </>
            ) : null}
            {draft.kind === "event" ? (
              <>
                <label htmlFor="auto-event" className={cn(labelClass, "mt-1")}>
                  Event name
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(["task.done", "task.failed", "task.created"] as const).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => patch({ eventName: preset })}
                      className={cn(
                        "inline-flex h-6 cursor-pointer items-center rounded-full border px-2.5 font-[family-name:var(--orbit-font-mono)] text-[length:var(--orbit-text-caption)]",
                        draft.eventName === preset
                          ? "bg-[var(--color-background-button-secondary)] text-foreground"
                          : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <TextInput
                  id="auto-event"
                  className="font-[family-name:var(--orbit-font-mono)]"
                  placeholder="task.done"
                  value={draft.eventName}
                  aria-invalid={errors.eventName !== undefined}
                  onChange={(event) => patch({ eventName: event.target.value })}
                />
                {errors.eventName ? <p className={errorClass}>{errors.eventName}</p> : null}
                <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                  Fires when a Board task is created, completed, or fails.
                </p>
              </>
            ) : null}
            {draft.kind === "manual" ? (
              <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">It runs when you press Run.</p>
            ) : null}
          </fieldset>

          {
            <div className="flex flex-col gap-1.5">
              <label htmlFor="auto-project" className={labelClass}>
                Project
              </label>
              <SelectBox
                id="auto-project"
                value={draft.projectId ?? ""}
                onChange={(event) => patch({ projectId: event.target.value === "" ? null : event.target.value })}
              >
                <option value="">Choose a project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.title}
                  </option>
                ))}
              </SelectBox>
              <p className="text-[length:var(--orbit-text-caption)] text-muted-foreground">
                Each run stays in this project's checkout. Select a project with a default model before running the workflow.
              </p>
            </div>
          }

          <section className="flex flex-col gap-2" aria-label="Steps">
            <div className="flex items-center justify-between">
              <h3 className={labelClass}>
                Steps ({draft.steps.length} of {MAX_STEPS})
              </h3>
            </div>
            {draft.steps.length === 0 ? (
              <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">No steps yet. A workflow without steps is a draft.</p>
            ) : null}
            <ol className="flex flex-col gap-2">
              {draft.steps.map((step, index) => {
                const error = errors.steps[step.id];
                return (
                  <li key={step.id} className={cn(SETTINGS_CARD, "flex flex-col gap-2.5 p-3")}>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex size-5 items-center justify-center rounded-md bg-muted text-xs font-medium text-muted-foreground tabular-nums">
                        {index + 1}
                      </span>
                      <SelectBox
                        aria-label={`Agent of step ${index + 1}`}
                        className="min-w-0 flex-1"
                        value={step.agentId}
                        onChange={(event) => patchStep(step.id, { agentId: event.target.value })}
                      >
                        <option value="">Choose an agent</option>
                        {agents.map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agent.name}
                          </option>
                        ))}
                      </SelectBox>
                      <IconButton label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => patch({ steps: moveStep(draft.steps, step.id, -1) })}>
                        <ArrowUp aria-hidden="true" />
                      </IconButton>
                      <IconButton label={`Move step ${index + 1} down`} disabled={index === draft.steps.length - 1} onClick={() => patch({ steps: moveStep(draft.steps, step.id, 1) })}>
                        <ArrowDown aria-hidden="true" />
                      </IconButton>
                      <IconButton label={`Remove step ${index + 1}`} onClick={() => patch({ steps: removeStep(draft.steps, step.id) })}>
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </div>
                    {draft.steps.length > 1 ? (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-2">
                          <span className={labelClass}>Waits for</span>
                          <SelectBox
                            aria-label={`What step ${index + 1} waits for`}
                            className="min-w-0 flex-1"
                            value={waitModeOf(step)}
                            onChange={(event) => patch({ steps: withWaitMode(draft.steps, step.id, event.target.value as WaitMode) })}
                          >
                            {WAIT_MODES.map((mode) => (
                              <option key={mode.id} value={mode.id}>
                                {mode.label}
                              </option>
                            ))}
                          </SelectBox>
                        </div>
                        {waitModeOf(step) === "list" ? (
                          <div className="flex flex-wrap gap-x-3 gap-y-1" role="group" aria-label={`Steps that step ${index + 1} waits for`}>
                            {draft.steps.map((other, otherIndex) =>
                              other.id === step.id ? null : (
                                <label key={other.id} className="flex items-center gap-1.5 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
                                  <input
                                    type="checkbox"
                                    checked={step.dependsOn?.includes(other.id) ?? false}
                                    onChange={(event) => patch({ steps: toggleWait(draft.steps, step.id, other.id, event.target.checked) })}
                                  />
                                  Step {otherIndex + 1}
                                </label>
                              ),
                            )}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <TextArea
                      aria-label={`Task of step ${index + 1}`}
                      rows={4}
                      placeholder="What should the agent do?"
                      value={step.prompt}
                      aria-invalid={error !== undefined}
                      onChange={(event) => patchStep(step.id, { prompt: event.target.value })}
                    />
                    {error ? <p className={errorClass}>{error}</p> : null}
                  </li>
                );
              })}
            </ol>
            <Button
              size="orbit"
              variant="outline"
              disabled={!canAddStep(draft.steps)}
              onClick={() => patch({ steps: addStep(draft.steps, agents[0]?.id ?? "") })}
              className="border-dashed"
            >
              <Plus aria-hidden="true" className="size-4" />
              {canAddStep(draft.steps) ? "Add step" : `Up to ${MAX_STEPS} steps`}
            </Button>
          </section>
        </div>
        <footer className="flex items-center gap-2 border-t border-[var(--orbit-border)] px-4 py-3">
          {failure ? (
            <p role="alert" className={cn(errorClass, "min-w-0 flex-1")}>
              {failure}
            </p>
          ) : (
            <span className="flex-1" />
          )}
          <Button size="orbit" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="orbit" variant="default" type="submit" disabled={saving}>
            Save
          </Button>
        </footer>
      </form>
    </aside>
  );
}
