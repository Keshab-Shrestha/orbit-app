import { PluginIcon } from "../../orbit/knowledge/PluginIcon";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { Dialog } from "../../orbit/knowledge/Dialog";
import { PluginDirectory } from "../../orbit/knowledge/PluginDirectory";
import { composioEndpoint } from "../../orbit/knowledge/PluginAccount";

type Server = { id: string; name: string; service?: string; selected: boolean };
type Approval = {
  id: string;
  thread: string;
  project: string;
  agent: string;
  plugin: string;
  tool: string;
  state: string;
  at: number;
};

async function request(action: string, id: string) {
  const bridge = (
    window as Window & {
      __TAURI_INTERNALS__?: {
        invoke: (name: string, args: { action: string; id: string }) => Promise<string>;
      };
    }
  ).__TAURI_INTERNALS__;
  if (!bridge) throw Error();
  return bridge.invoke("plugin_account", { action, id });
}

export function ChatPlugins({
  open,
  onClose,
  thread,
  project,
  draft = "",
  insert,
}: {
  open: boolean;
  draft?: string;
  onClose: () => void;
  thread: string;
  project: string;
  insert: (text: string) => void;
}) {
  const [query, search] = useState("");
  const [servers, setServers] = useState<Server[]>([]);
  const [live, setLive] = useState<Approval[]>([]);
  const [activityError, setActivityError] = useState(false);
  const [pending, setPending] = useState<Approval[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(0);
  const selected = servers.filter((p) => p.selected);
  const manage = useCallback(
    async (action = "list", id = "") => {
      const revision = ++version.current;
      setBusy(true);
      setError("");
      let list: unknown;
      try {
        list = JSON.parse(await request("chat", JSON.stringify([project, thread, action, id])));
      } catch {
        list = null;
      }
      if (revision !== version.current) return;
      setBusy(false);
      if (!Array.isArray(list)) {
        setError("Could not check plugin access. Reopen this menu to retry.");
        return;
      }
      setServers(list);
      return list as Server[];
    },
    [project, thread],
  );
  useEffect(() => {
    void manage();
  }, [manage, open]);

  useEffect(() => {
    if (!selected.length) {
      setPending([]);
      setLive([]);
      setActivityError(false);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const snapshot = JSON.parse(await request("activity", "all")) as { calls: Approval[] };
        if (stopped) return;
        const calls = snapshot.calls.filter(row => row.thread === thread && row.project === project && row.agent === "chat");
        setPending(calls.filter(row => row.state === "Needs approval"));
        setLive(calls.sort((a,b) => b.at - a.at).slice(0, 5));
        setActivityError(false);
      } catch {
        if (!stopped) {
          setPending([]);
          setLive([]);
          setActivityError(true);
        }
      }
      if (!stopped) timer = setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [selected.length, thread, project]);

  const answer = async (id: string, action: "approve" | "deny") => {
    try {
      await request(action, id);
      setPending((rows) => rows.filter((row) => row.id !== id));
    } catch {
      setError("Could not confirm the decision. Check plugin activity.");
    }
  };

  return (
    <>
      <Dialog open={open} onClose={onClose} title="Chat plugins" wide>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <strong className="text-sm">Installed · {selected.length} selected</strong>
            <Link
              to="/orbit/library"
              search={{ tab: "plugins" }}
              className="text-xs text-[var(--orbit-chat-gold)]"
            >
              Manage plugins
            </Link>
          </div>
          <p className="my-2 text-xs text-muted-foreground">
            Select trusted servers for this chat until Orbit’s engine restarts. Each tool call needs
            your approval.
          </p>
          {error && (
            <p role="alert" className="my-2 text-xs">
              {error}
            </p>
          )}
          {!servers.length && !error && (
            <p className="py-2 text-xs">
              {busy ? "Checking servers…" : "Find your first connection below."}
            </p>
          )}
          <div className="max-h-36 overflow-y-auto">
            {servers
              .filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
              .map((p) => (
                <div
                  key={p.id}
                  className="flex items-center gap-2 border-t border-border/50 py-1.5"
                >
                  <button
                    type="button"
                    aria-pressed={p.selected}
                    disabled={busy}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1.5 hover:bg-accent"
                    onClick={() => void manage(p.selected ? "remove" : "add", p.id)}
                  >
                    <span className="grid size-4 shrink-0 place-items-center rounded border border-border">
                      {p.selected && <Check className="size-3 text-[var(--orbit-chat-gold)]" />}
                    </span>
                    <PluginIcon service={p.service} size="small" />
                    <span className="truncate">{p.name}</span>
                  </button>
                  {p.selected && (
                    <button
                      type="button"
                      className="rounded-md px-2 py-1 text-xs hover:bg-accent"
                      onClick={() => {
                        onClose();
                        insert("Use the " + p.name + " plugin to ");
                      }}
                    >
                      Use in prompt
                    </button>
                  )}
                </div>
              ))}
          </div>
          {activityError && <p role="status" className="text-xs">Activity unavailable. Reconnecting…</p>}
          {live.length > 0 && <details className="my-2 text-xs">
            <summary className="cursor-pointer">Recent calls · {live[0]?.tool} · {live[0]?.state}</summary>
            {live.map(call => <p className="truncate py-1" key={call.id}>
              {servers.find(s => s.id === call.plugin)?.name ?? "Plugin"} · {call.tool} · {call.state}
            </p>)}
          </details>}
          <PluginDirectory draft={draft}
            query={query}
            search={search}
            onUse={async (plugin, name) => {
              const rows = await manage("add", plugin.id);
              if (!rows?.some((row) => row.id === plugin.id && row.selected)) throw Error();
              onClose();
              const label =
                plugin.source === composioEndpoint && name !== "Composio"
                  ? name + " through Composio"
                  : name;
              insert("Use " + label + " to ");
            }}
          />
        </div>
      </Dialog>
      {pending.slice(0, 1).map((row) => (
        <div
          key={row.id}
          role="status"
          className="absolute bottom-full left-0 z-20 flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg"
        >
          <PluginIcon service={servers.find((p) => p.id === row.plugin)?.service} size="small" />
          <span className="break-all">
            {servers.find((p) => p.id === row.plugin)?.name ?? "Plugin"} · {row.tool}
          </span>
          <button
            type="button"
            className="rounded-lg border px-2 py-1"
            onClick={() => void answer(row.id, "deny")}
          >
            Deny
          </button>
          <button
            type="button"
            className="rounded-lg border px-2 py-1 text-[var(--orbit-chat-gold)]"
            onClick={() => void answer(row.id, "approve")}
          >
            Allow once
          </button>
        </div>
      ))}
    </>
  );
}
