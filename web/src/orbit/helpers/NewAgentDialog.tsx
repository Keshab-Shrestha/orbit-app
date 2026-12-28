import { stages, suggestedStage } from "./deliveryRoutes";
import { useState } from "react";

import type { Agent, AgentTier } from "../api";
import { DEPARTMENT_MAX, SOUL_MAX } from "./agentForm";
import { ErrorLine, Field, SelectInput, TextArea, TextInput } from "./controls";
import { Button } from "../../components/ui/button";
import { Modal } from "./Modal";

export interface NewAgentValues {
  readonly name: string;
  readonly role: string;
  readonly reportsTo: string | null;
  readonly tier: AgentTier;
  /** Empty means: no department. */
  readonly department: string;
  /** Markdown. Empty means: no soul yet. */
  readonly soul: string;
  readonly stage?: string;
}

export interface NewAgentDialogProps {
  readonly agents: ReadonlyArray<Agent>;
  readonly onCreate: (values: NewAgentValues) => Promise<void>;
  readonly onClose: () => void;
}

/** Name, role, manager, tier, department and soul of a new agent. */
export function NewAgentDialog({ agents, onCreate, onClose }: NewAgentDialogProps) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [reportsTo, setReportsTo] = useState("");
  const [tier, setTier] = useState<AgentTier>("agent");
  const [department, setDepartment] = useState("");
  const [stage, setStage] = useState("");
  const [soul, setSoul] = useState("");
  const departments = [
    ...new Set(agents.flatMap((agent) => (agent.department ? [agent.department] : []))),
  ];
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const valid = name.trim() !== "" && role.trim() !== "";

  const submit = () => {
    setSaving(true);
    setError(null);
    onCreate({
      name: name.trim(),
      role: role.trim(),
      reportsTo: reportsTo || null,
      tier,
      department: department.trim(),
      stage,
      soul,
    }).then(
      () => onClose(),
      (cause: unknown) => {
        setSaving(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };

  return (
    <Modal title="New agent" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !saving) submit();
        }}
      >
        <Field label="Name" htmlFor="new-agent-name">
          <TextInput
            id="new-agent-name"
            value={name}
            maxLength={40}
            autoFocus
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Role" htmlFor="new-agent-role">
          <TextInput
            id="new-agent-role"
            value={role}
            maxLength={120}
            placeholder="For example: Writer and editor"
            onChange={(event) => setRole(event.target.value)}
          />
        </Field>
        <Field label="Reports to" htmlFor="new-agent-manager">
          <SelectInput
            id="new-agent-manager"
            value={reportsTo}
            onChange={(event) => setReportsTo(event.target.value)}
          >
            <option value="">You</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </SelectInput>
        </Field>
        <p className="text-xs text-muted-foreground">
          {name.trim() || "New agent"} reports to{" "}
          {agents.find((a) => a.id === reportsTo)?.name ?? "you"}
        </p>
        <Field label="Department" htmlFor="new-agent-department">
          <TextInput
            id="new-agent-department"
            value={department}
            maxLength={DEPARTMENT_MAX}
            list="new-agent-departments"
            placeholder="Optional"
            onChange={(event) => setDepartment(event.target.value)}
          />
          <datalist id="new-agent-departments">
            {departments.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </Field>
        <Field label="Delivery stage" htmlFor="new-agent-stage">
          <SelectInput
            id="new-agent-stage"
            value={stage}
            onChange={(event) => setStage(event.target.value)}
          >
            <option value="">From role · {suggestedStage(role)}</option>
            {stages.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </SelectInput>
        </Field>
        <details className="space-y-3 rounded-(--surface-radius) border bg-card p-3">
          <summary className="cursor-pointer text-sm font-medium">Advanced · Tier and soul</summary>
          <Field label="Tier" htmlFor="new-agent-tier">
            <SelectInput
              id="new-agent-tier"
              value={tier}
              onChange={(event) => setTier(event.target.value as AgentTier)}
            >
              <option value="ceo">CEO</option>
              <option value="manager">Manager</option>
              <option value="agent">Agent</option>
            </SelectInput>
          </Field>
          <Field label="Soul (Markdown)" htmlFor="new-agent-soul">
            <TextArea
              id="new-agent-soul"
              value={soul}
              rows={6}
              maxLength={SOUL_MAX}
              className="font-mono"
              placeholder="Optional. Who the agent is, how it works and its rules."
              onChange={(event) => setSoul(event.target.value)}
            />
          </Field>
        </details>
        {error ? <ErrorLine>{error}</ErrorLine> : null}
        <div className="flex justify-end gap-2">
          <Button size="orbit" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button size="orbit" type="submit" variant="default" disabled={!valid || saving}>
            {saving ? "Creating" : "Create agent"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
