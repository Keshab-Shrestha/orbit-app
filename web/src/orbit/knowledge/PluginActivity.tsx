import { useCallback } from "react";
import { useOrbitApi, useOrbitQuery, type OrbitApi } from "../api";
import { openActivity } from "../overview/activity";
import { useVoiceActions } from "../voice/voiceActions";
import { PluginProbe } from "./PluginProbe";

// The native probe is keyed by the plugin ID. Separate provider worker
// snapshots have no plugin ID, so a matching display name is insufficient.
export function PluginActivity({ id }: { id: string }) {
  const api = useOrbitApi();
  const load = useCallback((client: OrbitApi) => client.plugins.get(id), [id]);
  const query = useOrbitQuery(["plugins"], load);
  const plugin = query.data?.kind === "mcp" && query.data.id === id ? query.data : null;
  const summary = plugin
    ? [plugin.name, plugin.enabled ? "Enabled" : "Off", plugin.trusted ? "Trusted" : "Asks before each call",
       plugin.status === "untested" ? "Not tested" : "Status " + plugin.status,
       "Assigned agents: " + plugin.agentIds.length].join(" · ")
    : query.status === "loading" ? "Checking server…" : "This server is unavailable.";
  const showAll = () => {
    openActivity("plugin-activity");
    return "All plugin activity.";
  };
  useVoiceActions([
    { phrases: ["read selected plugin activity"], run: () => summary },
    { phrases: ["show all plugin activity"], run: showAll },
  ]);
  return (
    <section className="space-y-3 rounded-(--surface-radius) border bg-card p-(--box-padding) text-sm" aria-label="Server activity">
      <h2 className="font-semibold break-words" role="status">{summary}</h2>
      {plugin && <PluginProbe api={api.plugins} servers={[plugin]} busy={false} onlyId={id} />}
      <p className="text-muted-foreground">
        Review managed calls above. Processes without a confirmed server ID appear in all plugin activity.
      </p>
      <button className="underline underline-offset-4" type="button" onClick={showAll}>
        Show all plugin activity
      </button>
    </section>
  );
}
