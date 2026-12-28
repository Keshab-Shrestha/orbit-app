import { readMacDefault } from "../../lib/macDefaults";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useState } from "react";

import type { Agent, NewTask } from "../api";
import { ErrorLine, Field, SelectInput, TextArea, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Modal } from "./Modal";

export interface NewTaskDialogProps {
  readonly agents: ReadonlyArray<Agent>;
  /** The agent the task starts with. */
  readonly presetAgentId?: string;
  readonly handoff?: { from: string; title: string; id: string } | null;
  readonly onCreate: (input: NewTask) => Promise<void>;
  readonly onClose: () => void;
}

/** What to do, who does it, and labels. The task starts in Queued. */
export function NewTaskDialog({
  agents,
  presetAgentId,
  handoff,
  onCreate,
  onClose,
}: NewTaskDialogProps) {
  const [title, setTitle] = useState(handoff ? ("Follow up · " + handoff.title).slice(0, 200) : "");
  const [detail, setDetail] = useState(
    handoff
      ? `Handoff from ${handoff.from}
Completed task · ${handoff.title}
Task ID · ${handoff.id}

`
      : "",
  );
  const machine = usePrimaryEnvironmentId();
  const [agentId, setAgentId] = useState(() => {
    const preferred = readMacDefault("agent", machine);
    return presetAgentId ?? agents.find((agent) => agent.id === preferred)?.id ?? "";
  });
  const [labels, setLabels] = useState(handoff ? "handoff" : "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const valid = title.trim() !== "" && (!agentId || agents.some((a) => a.id === agentId));

  const submit = () => {
    setSaving(true);
    setError(null);
    onCreate({
      title: title.trim(),
      detail: detail.trim(),
      agentId: agentId || null,
      labels: labels
        .split(",")
        .map((label) => label.trim())
        .filter((label) => label !== ""),
    }).then(
      () => onClose(),
      (cause: unknown) => {
        setSaving(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  return (
    <Modal title="New task" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !saving) submit();
        }}
      >
        <Field label="Task" htmlFor="new-task-title">
          <TextInput
            id="new-task-title"
            value={title}
            autoFocus
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Details" htmlFor="new-task-detail">
          <TextArea
            id="new-task-detail"
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
          />
        </Field>
        <Field label="Agent" htmlFor="new-task-agent">
          <SelectInput
            id="new-task-agent"
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
          >
            <option value="">Not assigned</option>
            {agentId && !agents.some((a) => a.id === agentId) && (
              <option disabled value={agentId}>
                Agent unavailable · choose another
              </option>
            )}
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Labels, separated by commas" htmlFor="new-task-labels">
          <TextInput
            id="new-task-labels"
            value={labels}
            onChange={(event) => setLabels(event.target.value)}
          />
        </Field>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <div className="flex justify-end gap-2">
          <Button size="orbit" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="orbit" type="submit" variant="default" disabled={!valid || saving}>
            {saving ? "Adding" : "Add task"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
