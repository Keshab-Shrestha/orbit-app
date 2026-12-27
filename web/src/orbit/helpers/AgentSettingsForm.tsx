import { useVoiceActions } from "../voice/voiceActions";
import { X } from "lucide-react";
import { useState } from "react";

import type { Agent, AgentTier, Skill } from "../api";
import { Button } from "../../components/ui/button";
import { Switch } from "../knowledge/controls";
import { ErrorLine, Field, SelectInput, TextInput } from "./controls";
import {
  addFolder,
  buildAgentPatch,
  DEPARTMENT_MAX,
  MAX_RUNS,
  MIN_RUNS,
  formFromAgent,
  MODEL_MAX,
  validateAgentForm,
  type AgentFormPatch,
} from "./agentForm";

export interface AgentSettingsFormProps {
  readonly agent: Agent;
  readonly skills: ReadonlyArray<Skill>;
  /** Every agent, for the department suggestions. */
  readonly agents?: ReadonlyArray<Agent>;
  readonly onSave: (patch: AgentFormPatch) => Promise<void>;
  readonly onCancel: () => void;
}

const HELP = "text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]";

/** Model, browser, plan first, folders and skills of one agent. One Save, one Cancel. */
export function AgentSettingsForm({ agent, skills, agents = [], onSave, onCancel }: AgentSettingsFormProps) {
  const [form, setForm] = useState(() => formFromAgent(agent));
  const [folder, setFolder] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = validateAgentForm(form);
  const invalid = errors.model !== undefined || errors.folders !== undefined || errors.department !== undefined || errors.maxRuns !== undefined;
  const departments = [...new Set(agents.flatMap((other) => (other.department === null ? [] : [other.department])))];

  const addTypedFolder = () => {
    setForm((current) => ({ ...current, folders: addFolder(current.folders, folder) }));
    setFolder("");
  };
  const toggleSkill = (id: string) =>
    setForm((current) => ({
      ...current,
      skillIds: current.skillIds.includes(id)
        ? current.skillIds.filter((item) => item !== id)
        : [...current.skillIds, id],
    }));

  const save = () => {
    setSaving(true);
    setError(null);
    onSave(buildAgentPatch(agent, form)).then(
      () => onCancel(),
      (cause: unknown) => {
        setSaving(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      },
    );
  };
  // A skill that was removed from the Library stays listed, so Save keeps or drops it on purpose.
  const automatic = skills.filter(skill =>
    skill.automaticAgentIds?.includes(agent.id) && form.skillIds.includes(skill.id)
  );
  useVoiceActions(automatic.length ? [{
    phrases: ["read automatic skills", "read soul matches"],
    run: () => agent.name + ". Matched from SOUL.md. " + automatic.map(skill => skill.name).join(". "),
  }] : []);
  const known = new Set(skills.map((skill) => skill.id));
  const lost = form.skillIds.filter((id) => !known.has(id));

  return (
    <form
      aria-label={`Settings of ${agent.name}`}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid && !saving) save();
      }}
    >
      <Field label="Tier" htmlFor="agent-tier">
        <SelectInput
          id="agent-tier"
          value={form.tier}
          onChange={(event) => setForm({ ...form, tier: event.target.value as AgentTier })}
        >
          <option value="ceo">CEO</option>
          <option value="manager">Manager</option>
          <option value="agent">Agent</option>
        </SelectInput>
      </Field>
      <Field label="Department" htmlFor="agent-department">
        <TextInput
          id="agent-department"
          value={form.department}
          list="agent-departments"
          placeholder="None"
          maxLength={DEPARTMENT_MAX}
          onChange={(event) => setForm({ ...form, department: event.target.value })}
        />
      </Field>
      <Field label="Runs at once" htmlFor="agent-max-runs">
        <TextInput
          id="agent-max-runs"
          type="number"
          inputMode="numeric"
          min={MIN_RUNS}
          max={MAX_RUNS}
          step={1}
          value={form.maxRuns}
          onChange={(event) => setForm({ ...form, maxRuns: event.target.value })}
        />
      </Field>
      <p className={HELP}>How many task runs of this agent may be active at the same time. More wait or go to another agent.</p>
      {errors.maxRuns ? <ErrorLine>{errors.maxRuns}</ErrorLine> : null}
      <datalist id="agent-departments">
        {departments.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      {errors.department ? <ErrorLine>{errors.department}</ErrorLine> : null}
      <Field label="Model" htmlFor="agent-model">
        <TextInput
          id="agent-model"
          value={form.model}
          placeholder="Project default"
          onChange={(event) => setForm({ ...form, model: event.target.value })}
        />
      </Field>
      <p className={HELP}>Empty means the project&apos;s default model. At most {MODEL_MAX} characters.</p>
      {errors.model ? <ErrorLine>{errors.model}</ErrorLine> : null}
      <Switch
        label="Browser"
        checked={form.browser}
        onChange={(browser) => setForm({ ...form, browser })}
      />
      <Field label="Folders" htmlFor="agent-folder">
        <span className="flex gap-2">
          <TextInput
            id="agent-folder"
            value={folder}
            placeholder="/Users/you/project"
            onChange={(event) => setFolder(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addTypedFolder();
              }
            }}
          />
          <Button size="orbit" variant="outline" onClick={addTypedFolder} disabled={folder.trim() === ""}>
            Add folder
          </Button>
        </span>
      </Field>
      <p className={HELP}>Folders this agent may change.</p>
      {form.folders.length > 0 ? (
        <ul aria-label="Folders" className="flex flex-col gap-1">
          {form.folders.map((item) => (
            <li key={item} className="flex items-center justify-between gap-2 text-[length:var(--orbit-text-body)]">
              <span className="min-w-0 break-all font-mono">{item}</span>
              <Button
                size="orbit"
                variant="ghost"
                aria-label={`Remove ${item}`}
                onClick={() =>
                  setForm({ ...form, folders: form.folders.filter((other) => other !== item) })
                }
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {errors.folders ? <ErrorLine>{errors.folders}</ErrorLine> : null}
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-[length:var(--orbit-text-caption)] font-medium">Skills</legend>
        {skills.length === 0 && lost.length === 0 ? <p className={HELP}>The Library has no skills.</p> : null}
        {skills.some((s) => s.id.startsWith("user:")) && (
          <p className={HELP}>Shared skills use the latest SKILL.md from ~/.claude/skills when a task starts.</p>
        )}
        {automatic.length > 0 && (
          <div className="my-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
            <p className="font-medium">Matched from SOUL.md · {automatic.length}</p>
            <p className="my-1 break-words">{automatic.map(skill => skill.name).join(" · ")}</p>
            <p className={HELP}>Uncheck a match and save to keep it off for this agent.</p>
          </div>
        )}
        {skills.map((skill) => (
          <label key={skill.id} className="flex items-center gap-2 text-[length:var(--orbit-text-body)]">
            <input
              type="checkbox"
              checked={form.skillIds.includes(skill.id)}
              disabled={skill.archived && !form.skillIds.includes(skill.id)}
              onChange={() => toggleSkill(skill.id)}
            />
            {skill.name}{skill.id.startsWith("user:") ? " · Shared / " + skill.id.slice(5) : ""}{automatic.includes(skill) ? " · Auto" : ""}{skill.archived ? " (archived source)" : ""}
          </label>
        ))}
        {lost.map((id) => (
          <label key={id} className="flex items-center gap-2 text-[length:var(--orbit-text-body)]">
            <input type="checkbox" checked onChange={() => toggleSkill(id)} />
            <span className="font-mono">{id}</span> (not in the Library)
          </label>
        ))}
      </fieldset>
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      <div className="flex justify-end gap-2">
        <Button size="orbit" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="orbit" type="submit" variant="default" disabled={invalid || saving}>
          {saving ? "Saving" : "Save"}
        </Button>
      </div>
    </form>
  );
}
