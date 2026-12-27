import {Inspect} from "../ui/ReviewPanel";
import {macDesktop} from "../../lib/macDefaults";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { VoiceConfirmation } from "../voice/confirmation";
import { useLayoutEffect } from "react";
import { Link } from "@tanstack/react-router";
import { ListChecks, MessageSquare, Pause, Play, Settings2, Trash2 } from "lucide-react";
import { useState } from "react";

import type { Agent, AgentUsage, Routine, Skill, SoulVersion } from "../api";
import { Chip, KeyValue, Mono, Section, StatusDot, LoadState } from "../ui";
import { SelectInput } from "./controls";
import { Button } from "../../components/ui/button";
import type { AgentLoad } from "./agentLoad";
import { AgentStateChip } from "./AgentStateChip";
import { agentTasksSearch, type AgentFormPatch } from "./agentForm";
import { AgentSettingsForm } from "./AgentSettingsForm";
import { compactCount } from "./format";
import { managerChoices } from "./orgModel";
import { SoulEditor } from "./SoulEditor";

export interface AgentDetailProps {
  readonly profile?: React.ReactNode;
  readonly agent: Agent;
  readonly agents: ReadonlyArray<Agent>;
  readonly versions: ReadonlyArray<SoulVersion>;
  readonly routines: ReadonlyArray<Routine>;
  readonly skills: ReadonlyArray<Skill>;
  readonly usage: AgentUsage | null;
  readonly now: Date;
  readonly load?: AgentLoad | undefined;
  readonly onSetPaused: (paused: boolean) => void;
  readonly onSaveSoul: (text: string) => Promise<void>;
  readonly onSetManager: (managerId: string | null) => void;
  readonly onSaveSettings: (patch: AgentFormPatch) => Promise<void>;
  readonly onGiveTask: () => void;
  readonly onChat: () => void;
  readonly onDelete: () => void;
}

/** Everything about one agent: state, soul, routines, skills and usage. */
export function AgentDetail(props: AgentDetailProps) {
  const { agent, agents, versions, routines, skills, usage, now } = props;
  const [editingSettings, setEditingSettings] = useState(false);
  const skillNames = skills.filter((s) => agent.skillIds.includes(s.id)).map((s) => s.name);
  const [confirming, setConfirming] = useState(false);
  const paused = agent.status === "paused";
  const choices = managerChoices(agents, agent.id);
  const [gate] = useState(() => new VoiceConfirmation());
  const change = paused ? "Resume" : "Pause";
  const revision = JSON.stringify([agent.id, agent.name, agent.status, editingSettings, confirming]);
  useVoiceTarget(revision);
  useLayoutEffect(() => () => gate.cancel(), [gate, revision]);
  const toggle = () => {
    gate.cancel();
    props.onSetPaused(!paused);
  };
  useVoiceActions(confirming ? [{ phrases: ["keep agent"], run: () => {
    setConfirming(false);
    return "Deletion canceled.";
  } }] : [
    { phrases: ["read agent details", "agent status"], run: () =>
      [agent.name, agent.role, agent.status, agent.model ?? "default model", skillNames.join(", ")].filter(Boolean).join(". ") },
    ...(!editingSettings ? [
      { phrases: ["edit agent settings"], run: () => { setEditingSettings(true); return "Editing " + agent.name; } },
      { phrases: ["ask in chat"], run: () => { props.onChat(); return "Opening a draft for " + agent.name; } },
      { phrases: ["give a task"], run: () => { props.onGiveTask(); return "New task for " + agent.name; } },
      { phrases: [change + " this agent"], run: () => {
        gate.request(revision);
        return change + " agent availability for " + agent.name + ". This changes the teammate setting. Say confirm agent change or cancel agent change.";
      } },
      { phrases: ["confirm agent change"], run: () => {
        if (!gate.consume(revision)) return "Review this agent first.";
        toggle();
        return change + " requested for " + agent.name;
      } },
      { phrases: ["cancel agent change"], run: () => { gate.cancel(); return "Canceled."; } },
    ] : []),
  ]);

  return (
    <article aria-label={`Agent ${agent.name}`} className="flex flex-col gap-4">
      <header className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[length:var(--orbit-text-title)] leading-tight font-semibold tracking-[-0.02em] text-[var(--orbit-fg)]">
              {agent.name}
            </h2>
            <p className="text-[length:var(--orbit-text-body)] leading-5 text-[var(--orbit-fg-2)] [overflow-wrap:anywhere]">
              {agent.role}
            </p>
          </div>
          <AgentStateChip status={agent.status} load={props.load} className="mt-1" />
        </div>
        {confirming ? (
          <div
            role="alertdialog"
            aria-label={`Delete ${agent.name}`}
            className="flex flex-wrap items-center gap-2 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-danger)] p-3"
          >
            <p className="flex-1 text-[length:var(--orbit-text-body)]">
              Delete {agent.name}? The soul and its versions go too. This cannot be undone.
            </p>
            <Button size="orbit" variant="outline" onClick={() => setConfirming(false)}>Keep</Button>
            <Button size="orbit" variant="destructive-outline" onClick={props.onDelete}>
              Delete for good
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="orbit" variant="default" onClick={props.onGiveTask}>
              <ListChecks aria-hidden="true" />
              Give a task
            </Button>
            <Button size="orbit" variant="outline" onClick={props.onChat} title="Open a main chat with this agent mentioned">
              <MessageSquare aria-hidden="true" />
              Ask in chat
            </Button>
            <Button size="orbit" variant="outline" onClick={toggle}>
              {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button size="orbit" variant="outline" onClick={() => setEditingSettings(true)} disabled={editingSettings}>
              <Settings2 aria-hidden="true" />
              Edit settings
            </Button>
            {macDesktop ? <details className="relative"><summary className="cursor-pointer rounded-lg border px-2 py-1 text-sm">More</summary>
              <div className="absolute right-0 z-10 mt-1 rounded-lg border bg-popover p-1 shadow-lg"><Button size="orbit" variant="destructive-outline" onClick={() => setConfirming(true)}>
              <Trash2 aria-hidden="true" />
              Delete
            </Button></div>
            </details> : (<Button size="orbit" variant="destructive-outline" onClick={() => setConfirming(true)}>
              <Trash2 aria-hidden="true" />
              Delete
            </Button>)}
          </div>
        )}
      </header>
          <Inspect area="agents" id={agent.id}/>
      {props.profile}

      {editingSettings ? (
        <AgentSettingsForm
          agent={agent}
          skills={skills}
          agents={agents}
          onSave={props.onSaveSettings}
          onCancel={() => setEditingSettings(false)}
        />
      ) : null}
      <KeyValue
        items={[
          ...(editingSettings ? [] : [
          { key: "Model", value: <Mono>{agent.model ?? "default model"}</Mono> },
          ]),
          {
            key: "Reports to",
            value: (
              <SelectInput
                aria-label="Reports to"
                value={agent.reportsTo ?? ""}
                onChange={(event) => props.onSetManager(event.target.value || null)}
                className="max-w-56"
              >
                <option value="">You</option>
                {choices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.name}
                  </option>
                ))}
              </SelectInput>
            ),
          },
          ...(editingSettings ? [] : [
          { key: "Browser", value: agent.browser ? "Allowed" : "Not allowed" },
          {
            key: "Folders",
            value:
              agent.folderGrants.length === 0 ? (
                "None"
              ) : (
                <span className="flex flex-col gap-0.5">
                  {agent.folderGrants.map((folder) => (
                    <Mono key={folder} className="break-all">
                      {folder}
                    </Mono>
                  ))}
                </span>
              ),
          },
          ]),
        ]}
      />

      <Section title="Skills" action={<Link to="/orbit/library" search={{ tab: "skills" }} className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] underline underline-offset-4">Library</Link>}>
        {skillNames.length === 0 ? (
          <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            No skills chosen.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {skillNames.map((name) => (
              <Chip key={name}>{name}</Chip>
            ))}
          </div>
        )}
      </Section>

      <Section title="Usage today">
        {usage === null ? (
          <LoadState>Loading usage…</LoadState>
        ) : (
          <KeyValue
            items={[
              { key: "Tokens", value: <Mono>{compactCount(usage.tokensToday)}</Mono> },
              { key: "Jobs done", value: <Mono>{usage.tasksDoneToday}</Mono> },
              { key: "Open jobs", value: macDesktop ? <Mono>{usage.openJobs}</Mono> : (
                    <Link to="/orbit/work" search={agentTasksSearch(agent.id)} className="underline underline-offset-4">
                      <Mono>{usage.openJobs}</Mono>
                    </Link>
                  ),
                },
            ]}
          />
        )}
      </Section>

      <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Edit soul and view versions</summary>
        <SoulEditor key={agent.soulVersion} versions={versions} initial={agent.soul} now={now} onSave={props.onSaveSoul} />
      </details>

      {!macDesktop && <p className="text-[length:var(--orbit-text-caption)]">
        <Link to="/orbit/work" search={agentTasksSearch(agent.id)} className="text-[var(--orbit-fg-2)] underline underline-offset-4">
          Tasks
        </Link>
      </p>}

      <Section title="Routines" action={<Link to="/orbit/automations" search={{ tab: "schedules" }} className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] underline underline-offset-4">All routines</Link>}>
        {routines.length === 0 ? (
          <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">No routines.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {routines.map((routine) => (
              <li
                key={routine.id}
                className="flex items-baseline justify-between gap-3 text-[length:var(--orbit-text-body)]"
              >
                <span className="min-w-0 truncate">{routine.name}</span>
                <span className="flex shrink-0 items-center gap-3">
                  <Mono>{routine.schedule}</Mono>
                  <StatusDot
                    tone={routine.paused ? "idle" : "success"}
                    label={routine.paused ? "Paused" : "On"}
                  />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

    </article>
  );
}
