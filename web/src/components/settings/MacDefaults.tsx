import { useState } from "react";
import type { EnvironmentId } from "@orbit/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { defaultSchema, preferenceKey, readMacDefault, macDesktop, computerName, type MacDefault } from "../../lib/macDefaults";
import { useOrbitQuery, type OrbitApi } from "../../orbit/api";
import { normalizeSpeech, useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

type Choice = { id: string; name: string; label: string };
function Picker({
  machine,
  kind,
  choices,
}: {
  machine: EnvironmentId;
  kind: MacDefault;
  choices: Choice[];
}) {
  const [selected, save] = useLocalStorage<string | null, string | null>(
    preferenceKey(kind, machine),
    null,
    defaultSchema,
  );
  const [saveError, setSaveError] = useState(false);
  const agent = kind === "agent";
  const title = agent ? "Default agent" : "New chat project";
  const reset = agent ? "Not assigned" : "Ask or use current project";
  const active = choices.find((c) => c.id === selected);
  const unavailable = !!selected && !active;
  const spoken = title.toLowerCase();
  const change = (id: string | null) => {
    if (id && !choices.some((c) => c.id === id)) return "That choice is no longer available.";
    save(id);
    const message =
      readMacDefault(kind, machine) === id
        ? title + " · " + (choices.find((c) => c.id === id)?.label ?? reset)
        : `Could not save this preference on this ${computerName}.`;
    setSaveError(readMacDefault(kind, machine) !== id);
    return message;
  };
  useVoiceTarget(JSON.stringify([machine, kind, selected, choices]));
  useVoiceActions([
    {
      phrases: ["read " + spoken],
      run: () => title + ". " + (active?.label ?? (unavailable ? "Unavailable" : reset)),
    },
    { phrases: ["reset " + spoken], run: () => change(null) },
    {
      phrases: ["list " + spoken + " choices"],
      run: () =>
        choices.map((c, i) => i + 1 + ". " + c.label).join(". ") || "No choices available.",
    },
    {
      phrases: ["set " + spoken + " to"],
      prefix: "set " + spoken + " to",
      run: (value) => {
        const name = normalizeSpeech(value);
        const number = name.match(
          /^option (\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/,
        );
        const ordinal =
          number &&
          (Number(number[1]) ||
            ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf(
              number[1]!,
            ) + 1);
        const matches = choices.filter((c, i) =>
          number
            ? i + 1 === ordinal
            : normalizeSpeech(c.name) === name || normalizeSpeech(c.label) === name,
        );
        if (matches.length !== 1)
          return (
            "Choose one " +
            spoken +
            ". Say list " +
            spoken +
            " choices, then set " +
            spoken +
            " to option and its number."
          );
        return change(matches[0]!.id);
      },
    },
  ]);
  const row = (
    <>
      <SettingsRow
        id={agent ? "mac-default-agent" : "mac-default-project"}
        title={title}
        description={
          agent
            ? `Use this agent for new tasks on this ${computerName} unless you choose another agent.`
            : active ? "New chats start in " + active.label + ". A project’s own + button uses that project."
              : `Choose an open project on this ${computerName} for New Chat. A project’s own + button always uses that project.`
        }
        control={
          <select
            aria-label={title}
            className="h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2 text-ui sm:max-w-64"
            disabled={!choices.length && !selected}
            value={selected ?? ""}
            onChange={(e) => change(e.target.value || null)}
          >
            <option value="">{reset}</option>
            {unavailable && (
              <option disabled value={selected ?? ""}>
                Unavailable
              </option>
            )}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        }
      />
      <div className="px-3 py-2 text-xs text-muted-foreground empty:hidden" role="status">
        {unavailable
          ? "Saved choice unavailable. Orbit will use the standard behavior."
          : saveError
            ? `Unable to save on this ${computerName}.`
            : !choices.length
              ? agent
                ? "Create a worker in Crew to choose one here."
                : "Open a project in Conversations to choose it here."
              : ""}
      </div>
    </>
  );
  return agent ? <SettingsSection title="New tasks">{row}</SettingsSection> : row;
}
const loadAgents = (api: OrbitApi) => api.agents.list();
function Agents({ machine }: { machine: EnvironmentId }) {
  const query = useOrbitQuery(["agents"], loadAgents);
  if (!query.data)
    return (
      <p role="status" id="mac-default-agent" tabIndex={-1}>
        {query.error ? (
          <button onClick={query.reload}>Couldn’t load agents. Retry</button>
        ) : (
          "Loading agents…"
        )}
      </p>
    );
  return (
    <Picker
      machine={machine}
      kind="agent"
      choices={query.data.map((a) => ({
        id: a.id,
        name: a.name,
        label:
          a.name +
          (query.data.some((b) => a.id !== b.id && a.name === b.name)
            ? " · " + a.role + " · " + a.id.slice(-6)
            : ""),
      }))}
    />
  );
}
function Projects({ machine }: { machine: EnvironmentId }) {
  const projects = useProjects();
  return (
    <Picker
      machine={machine}
      kind="project"
      choices={projects
        .filter((p) => p.environmentId === machine && p.archivedAt == null)
        .map((p) => ({ id: p.id, name: p.title, label: p.title + " · " + p.workspaceRoot }))}
    />
  );
}
export function MacDefaults({ kind }: { kind: MacDefault }) {
  const machine = usePrimaryEnvironmentId();
  const { scope } = useSettingsScope();
  if (!macDesktop || !machine) return null;
  if (
    scope.kind !== "all" &&
    !(scope.kind === "environment" && scope.environmentIds.includes(machine))
  )
    return null;
  return kind === "agent" ? (
    <Agents key={machine} machine={machine} />
  ) : (
    <Projects key={machine} machine={machine} />
  );
}
