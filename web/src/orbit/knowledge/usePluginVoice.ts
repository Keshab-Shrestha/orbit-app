import {macDesktop} from "../../lib/macDefaults";
import { useLayoutEffect, useRef } from "react";
import type { Plugin, OrbitApi } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import type { useRun } from "./useRun";

function revision(p: Plugin) {
  return JSON.stringify([p.id, p.kind, p.name, p.source, p.enabled, p.trusted, p.agentIds, p.status, p.tools]);
}

function describe(p: Plugin) {
  return [p.name, p.enabled ? "Enabled" : "Disabled", p.status,
    p.kind === "mcp" ? (p.trusted ? "Trusted" : macDesktop ? "Not trusted. Managed calls blocked." : "Asks before each call") : "Skill pack",
    p.tools.length + " tools", p.agentIds.length + " agents"].join(". ");
}

export function usePluginVoice(
  api: OrbitApi["plugins"], plugins: readonly Plugin[], selectedId: string | null,
  select: (id: string | null) => void, available: boolean, busy: boolean,
  run: ReturnType<typeof useRun>["run"],
) {
  const selected = plugins.find(p => p.id === selectedId);
  const key = JSON.stringify([plugins.map(p => p.id), selected && revision(selected), available]);
  const generation = useRef(0);
  useLayoutEffect(() => () => { generation.current++; }, [key]);
  useVoiceTarget(key);
  useVoiceActions([
    { phrases: ["read plugins", "list plugins"], run: () => plugins.length ?
      plugins.length + " plugins. " + plugins.slice(0, 6).map((p, i) => (i + 1) + ". " + p.name + ". " + p.status).join(". ") +
        (plugins.length > 6 ? ". Say read plugins page 2." : "") : "No plugins installed." },
    { phrases: ["read plugins page"], prefix: "read plugins page", run: value => {
      const start = (Number(value.replace(/[.!?]$/, "")) - 1) * 6;
      if (!Number.isInteger(start / 6) || start < 0 || start >= plugins.length) return "Choose a valid plugin page.";
      return plugins.slice(start, start + 6).map((p, i) => (start + i + 1) + ". " + p.name + ". " + p.status).join(". ");
    } },
    { phrases: ["select plugin"], prefix: "select plugin", run: value => {
      const index = Number(value.match(/^(\d+)[.!?]?$/)?.[1]) - 1;
      const matches = plugins.filter(p => p.name.toLowerCase() === value.trim().replace(/[.!?]$/, "").toLowerCase());
      const plugin = Number.isInteger(index) ? plugins[index] : matches.length === 1 ? matches[0] : undefined;
      select(plugin?.id ?? null);
      if (!plugin) return "Choose a plugin by number.";
      document.getElementById("orbit-plugin-" + (plugins.indexOf(plugin) + 1))?.scrollIntoView({ block: "nearest" });
      return describe(plugin);
    } },
    ...(selected ? [{ phrases: ["read plugin details", "plugin status"], run: () => describe(selected) }] : []),
  ]);

  function target(action: "enable" | "disable" | "test" | "revoke" | "remove", impact: string) {
    if (!selected || busy) return null;
    const plugin = selected;
    return {
      revision: key,
      preview: "Plugin " + (plugins.indexOf(plugin) + 1) + ". " + plugin.name + ". " + impact,
      confirm: "plugin " + action,
      execute: async () => {
        const version = generation.current;
        if (action === "test") {
          // Return the command channel to the user while the handshake is in flight.
          const fresh = await api.get(plugin.id).catch(() => null);
          if (!fresh || revision(fresh) !== revision(plugin) || generation.current !== version)
            return "Plugin changed. Review it again.";
          if (!fresh.enabled || !fresh.trusted) return "Enable this plugin and review its trust settings before testing.";
          const result = run("test:" + plugin.id, () => api.test(plugin.id));
          return Promise.race([
            result.then(value => value ? "Connection test. " + value.status : "Connection test failed. Check the error on screen."),
            new Promise<string>(resolve => setTimeout(() => resolve(
              "Connection test requested. Say read plugin test or stop plugin test.",
            ), 350)),
          ]);
        }
        return await run(action + ":" + plugin.id, async () => {
          const fresh = await api.get(plugin.id);
          if (!fresh || revision(fresh) !== revision(plugin) || generation.current !== version)
            return "Plugin changed. Review it again.";
          if (action === "remove") {
            await api.remove(plugin.id);
            return "Removed " + plugin.name;
          }
          return describe(await api.update(plugin.id, action === "revoke" ? { trusted: false } : { enabled: action === "enable" }));
        }) ?? "Plugin action failed. Check the error on screen.";
      },
    };
  }
  const server = selected?.kind === "mcp";
  useConfirmedAction("plugin.enabled", [selected?.enabled ? "disable plugin" : "enable plugin"],
    selected?.enabled ? target("disable", "Disable for all assigned agents?") : target("enable", "Allow assigned agents to use this plugin?"));
  useConfirmedAction("plugin.test", ["test plugin"], server && available ? target("test", "Start or contact this server to test its connection?") : null);
  useConfirmedAction("plugin.revoke", ["revoke plugin trust"], server && selected.trusted ? target("revoke", macDesktop ? "Revoke trust and block new managed calls? Running jobs may continue." : "Require approval for each tool call?") : null);
  useConfirmedAction("plugin.remove", ["remove plugin"], server ? target("remove", "Delete this server configuration used by " + selected.agentIds.length + " agents?") : null);
}
