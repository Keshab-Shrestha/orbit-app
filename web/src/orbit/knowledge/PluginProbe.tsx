import { useEffect, useRef, useState } from "react";
import type { OrbitApi, Plugin } from "../api";
import type { ProbeStatus } from "../api/knowledgeTypes";
import { Button } from "../../components/ui/button";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useVoiceActions } from "../voice/voiceActions";

const labels = {
  starting: "Starting connection",
  initializing: "Waiting for the server handshake",
  discovering: "Discovering tools",
  stopping: "Stopping the connection test",
  saving: "Saving the result",
};

// The test can be owned by another window. Never infer the target from the
// current selection, or expose the command, environment or server response.
export function PluginProbe({
  api,
  servers,
  busy,
  onlyId,
}: {
  onlyId?: string;
  api: OrbitApi["plugins"];
  servers: readonly Plugin[];
  busy: boolean;
}) {
  const [status, setStatus] = useState<ProbeStatus | null>(null);
  const [receipt, report] = useState("");
  const lock = useRef(false);
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const next = await api.status().catch(() => null);
      if (closed) return;
      setStatus(next);
      timer = setTimeout(poll, next?.probe || busy ? 500 : 5000);
    }
    void poll();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [api, busy]);
  // A single test slot is shared across servers. Never display a different
  // server's test, or expose its stop action, on a scoped Activity page.
  const probe = onlyId && status?.probe?.id !== onlyId ? undefined : status?.probe;
  const plugin = servers.find((p) => p.id === probe?.id);
  const text = probe
    ? (plugin?.name ?? "Plugin") + ". " + labels[probe.stage]
    : status
      ? "No connection test running."
      : "Connection test status unavailable.";
  const stop = async () => {
    if (onlyId || !probe || !api.stopTest || lock.current) return "Stop unavailable.";
    lock.current = true;
    const result = await api.stopTest(probe.id, probe.token).then(
      () => "Stop requested. The previous test result is unchanged.",
      () => "Could not stop that test. Check its current status.",
    );
    lock.current = false;
    report(result);
    return result;
  };
  const canStop =
    !onlyId && probe && plugin && api.stopTest && probe.stage !== "stopping" && probe.stage !== "saving";
  useVoiceActions([{ phrases: ["read plugin test", "read connection test"], run: () => text }]);
  useConfirmedAction(
    "plugin.stopTest",
    ["stop plugin test"],
    canStop
      ? {
          revision: JSON.stringify([probe.id, probe.token]),
          preview: "Stop the current connection test for " + plugin.name + "?",
          confirm: "plugin test stop",
          execute: stop,
        }
      : null,
  );
  if (!probe && !receipt && !busy && !onlyId) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
      <span className="flex-1" role="status">
        {probe || busy || !receipt ? text : receipt}
      </span>
      {canStop && (
        <Button size="xs" variant="outline" onClick={() => void stop()}>
          Stop plugin test
        </Button>
      )}
      {!probe && receipt && (
        <Button size="xs" variant="ghost" onClick={() => report("")}>
          Dismiss
        </Button>
      )}
    </div>
  );
}
