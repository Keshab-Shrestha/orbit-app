import { useCallback, useRef, useState } from "react";
import { useOrbitApi, useOrbitQuery, type OrbitApi, type Plugin } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { Button } from "../../components/ui/button";

export function PluginAccess({ plugin }: { plugin: Plugin }) {
  const api = useOrbitApi();
  const load = useCallback((client: OrbitApi) => client.agents.list(), []);
  const roster = useOrbitQuery(["agents"], load);
  const agents = roster.data ?? [];
  const [id, select] = useState("");
  const agent = agents.find((a) => a.id === id);
  const assigned = !!agent && plugin.agentIds.includes(agent.id);
  const [message, report] = useState("");
  const lock = useRef(false);
  const names = agents.filter((a) => plugin.agentIds.includes(a.id)).map((a) => a.name);
  const summary = names.length
    ? "Assigned to " + names.join(", ")
    : plugin.agentIds.length
      ? "Checking assigned agents."
      : "No agent access. Select an agent to grant access.";
  const preview = agent
    ? (assigned ? "Revoke " : "Grant ") +
      agent.name +
      " access to " +
      plugin.name +
      (assigned ? "?" : " across projects, including all tools?")
    : "";
  async function apply() {
    if (!agent || lock.current) return "Choose an agent first.";
    lock.current = true;
    return (async () => {
      try {
        const fresh = await api.plugins.get(plugin.id);
        if (!fresh || JSON.stringify(fresh) !== JSON.stringify(plugin))
          return "Server changed. Review access again.";
        const updated = await api.plugins.update(plugin.id, {
          agentIds: assigned
            ? plugin.agentIds.filter((value) => value !== agent.id)
            : [...plugin.agentIds, agent.id],
        });
        select("");
        return updated.agentIds.includes(agent.id)
          ? "Access granted. Start a new agent session."
          : "Access revoked for " + agent.name;
      } catch {
        return "Could not update access. Review the server and try again.";
      }
    })().finally(() => {
      lock.current = false;
    });
  }
  useVoiceActions([
    { phrases: ["read plugin access", "who has plugin access"], run: () => summary },
    {
      phrases: ["choose plugin agent"],
      prefix: "choose plugin agent",
      run: (value) => {
        const text = value
          .trim()
          .replace(/[.!?]$/, "")
          .toLowerCase();
        const matches = agents.filter(
          (a, i) => a.name.toLowerCase() === text || String(i + 1) === text,
        );
        const next = matches.length === 1 ? matches[0] : undefined;
        select(next?.id ?? "");
        return next
          ? next.name + " selected. Say change plugin access."
          : "Choose one agent by number.";
      },
    },
  ]);
  useConfirmedAction(
    "plugin.access",
    ["change plugin access"],
    agent
      ? {
          revision: JSON.stringify([plugin, agent.id]),
          preview,
          confirm: "plugin access",
          execute: async () => {
            const result = await apply();
            report(result);
            return result;
          },
        }
      : null,
  );
  return (
    <div className="space-y-2 rounded-(--surface-radius) border bg-card p-3 text-sm">
      <div className="font-medium">Agent access</div>
      <p className="text-muted-foreground">{summary}</p>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Choose plugin agent"
          className="max-w-full rounded-lg border bg-background px-2"
          value={id}
          onChange={(e) => {
            select(e.target.value);
            report("");
          }}
        >
          <option value="">Choose an agent</option>
          {agents.map((item, i) => (
            <option key={item.id} value={item.id}>
              {i + 1}. {item.name}
              {plugin.agentIds.includes(item.id) ? " · Assigned" : ""}
            </option>
          ))}
        </select>
        {agent && (
          <Button size="orbit" variant="outline" onClick={() => void apply().then(report)}>
            {assigned ? "Revoke access" : "Grant access"}
          </Button>
        )}
      </div>
      {preview && <p>{preview}</p>}
      <p role="status">{roster.status === "error" ? "Could not load agents." : message}</p>
    </div>
  );
}
