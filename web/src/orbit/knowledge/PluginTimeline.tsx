import { useCallback, useEffect, useState, useRef } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useOrbitQuery, type OrbitApi } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { Button } from "../../components/ui/button";

type Call = {
  id: string;
  plugin: string;
  agent: string;
  project: string;
  thread: string;
  tool: string;
  at: number;
  state: string;
  background?: boolean;
  canRefresh?: boolean;
  canCancel?: boolean;
};
type Block = Omit<Call, "state" | "at" | "thread">;
type Snapshot = { calls: Call[]; paused: boolean; blocks: Block[] };
async function request(action: string, id = "all") {
  const bridge = window as Window & {
    __TAURI_INTERNALS__?: {
      invoke: (name: string, args: { id: string; action: string }) => Promise<string>;
    };
  };
  return bridge.__TAURI_INTERNALS__?.invoke("plugin_account", { action, id });
}

async function readSnapshot() {
  const raw = await request("activity");
  if (!raw) throw Error();
  const next = JSON.parse(raw) as Snapshot;
  if (!Array.isArray(next.calls) || !Array.isArray(next.blocks)) throw Error();
  return { next, raw };
}

export function PluginTimeline({
  only,
  threads,
  environment,
  approvals = false,
}: {
  only?: string;
  threads?: readonly string[];
  environment?: string;
  approvals?: boolean;
}) {
  const primary = usePrimaryEnvironmentId();
  const [snapshot, update] = useState<Snapshot>({ calls: [], paused: false, blocks: [] });
  const { calls: rows, paused, blocks } = snapshot;
  const [rule, pickRule] = useState("");
  const [failed, unavailable] = useState(false);
  const [message, say] = useState("");
  const [selected, select] = useState("");
  const load = useCallback(
    async (client: OrbitApi) => Promise.all([client.plugins.list(), client.agents.list()]),
    [],
  );
  const labels = useOrbitQuery(["agents", "plugins"], load);
  useEffect(() => {
    let ended = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const { next, raw } = await readSnapshot();
        if (ended) return;
        update((prev) => (JSON.stringify(prev) === raw ? prev : next));
        unavailable(false);
      } catch {
        if (!ended) {
          unavailable(true);
          update({ calls: [], paused: false, blocks: [] });
        }
      }
      if (!ended) timer = setTimeout(refresh, document.hidden ? 6000 : 1500);
    }
    void refresh();
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, []);
  const visible = rows.filter(
    (r) =>
      (!only || r.plugin === only) &&
      (!threads || threads.includes(r.thread)) &&
      (!environment || environment === primary) &&
      (!approvals || r.state === "Needs approval"),
  );
  const waiting = visible.filter((r) => r.state === "Needs approval");
  const running = (r: Call) =>
    ["Working", "Needs input", "Cancel requested", "Checking", "Dispatched"].includes(r.state);
  const ordered = [
    ...waiting,
    ...visible.filter(running),
    ...visible.filter((r) => r.state !== "Needs approval" && !running(r)),
  ];
  const announced=useRef<string|null>(null);
  const order=JSON.stringify(ordered.map(r=>[r.id,r.at,r.state,r.canRefresh,r.canCancel]));
  function numbered(index:string) {
    if (announced.current!==null && announced.current!==order) return null;
    return ordered[Number(index)-1];
  }
  const controls=(r:Call)=>r.state==="Unknown"
    ? "Outcome unknown. Check the provider before retrying."
    : r.state==="Cancel requested" ? "Cancellation requested. Waiting for provider confirmation."
    : r.canCancel ? "Cancellation available. Charges may still apply."
    : r.canRefresh ? "Status only. Provider does not offer cancellation."
    : "No live provider controls.";
  const jobs = ordered.filter((r) => r.background);
  const selectedCall = ordered.find((row) => row.id === selected);
  const rules = blocks.filter((b) => !only || b.plugin === only);
  const selectedRule = rules.find((b) => b.id === rule);
  const full = !threads && !approvals && !failed;
  const active =
    waiting.find((r) => r.id === selected) ??
    (!selected && waiting.length === 1 ? waiting[0] : undefined);
  const label = (r: Call) =>
    [
      labels.data?.[1].find((a) => a.id === r.agent)?.name ?? "Agent " + r.agent.slice(0, 8),
      labels.data?.[0].find((p) => p.id === r.plugin)?.name ?? "Server " + r.plugin.slice(0, 8),
      r.tool,
      r.state,
    ].join(" · ");
  const answer = async (row: Call, action: "approve" | "deny") => {
    const result =
      (await request(action, row.id).catch(() => null)) ?? "Could not confirm this request.";
    say(result);
    select("");
    return result;
  };
  const change = async (action: string, id = "all") => {
    const text = (await request(action, id).catch(() => null)) ?? "Could not apply change.";
    say(text);
    return text;
  };
  useConfirmedAction(
    "plugin.pause",
    [paused ? "resume new plugin calls" : "pause new plugin calls"],
    full
      ? {
          revision: String(paused),
          confirm: "plugin policy",
          preview: paused
            ? "Resume new calls with approval?"
            : "Pause new managed plugin calls on this Mac? Running calls continue.",
          execute: () => change(paused ? "resume" : "pause"),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.block",
    ["block this tool"],
    full && selectedCall
      ? {
          revision: selectedCall.id,
          confirm: "tool block",
          preview: label(selectedCall) + ". Block this tool for the agent in this project?",
          execute: () => change("block", selectedCall.id),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.project",
    ["block plugin in project"],
    full && selectedCall
      ? {
          revision: selectedCall.id,
          confirm: "project block",
          preview: label(selectedCall) + ". Block this server for the agent in this project?",
          execute: () => change("blockproject", selectedCall.id),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.unblock",
    ["remove plugin restriction"],
    full && selectedRule
      ? {
          revision: selectedRule.id,
          confirm: "remove restriction",
          preview:
            "Allow requests again for " +
            selectedRule.tool +
            " in project " +
            selectedRule.project.slice(0, 8) +
            "?",
          execute: () => change("unblock", selectedRule.id),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.jobCancel",
    ["cancel plugin job"],
    selectedCall?.canCancel && !["Unknown","Cancel requested"].includes(selectedCall.state)
      ? {
          revision: JSON.stringify([selectedCall.id, selectedCall.at, selectedCall.state]),
          preview:
            label(selectedCall) + ". Ask the provider to cancel this job? Charges may still apply.",
          confirm: "job cancellation",
          execute: () => change("jobcancel", selectedCall.id),
        }
      : null,
  );
  useVoiceActions([
    {
      phrases: ["read plugin jobs"],
      run: () => {
        announced.current=order;
        return failed
          ? "Job history unavailable."
          : jobs
              .map(
                (job) =>
                  String(ordered.indexOf(job) + 1) +
                  ". " +
                  label(job) +
                  ". "+controls(job),
              )
              .join(". ") || "No managed background jobs.";
      },
    },
    {
      phrases:["read plugin job controls"],
      run:()=>selectedCall?.background ? controls(selectedCall) : "Select a plugin job first.",
    },
    {
      phrases: ["select plugin job"],
      prefix: "select plugin job",
      run: (value) => {
        const job = numbered(value);
        if(job===null)return "Jobs changed. Say read plugin jobs again.";
        select(job?.background ? job.id : "");
        return job?.background
          ? label(job) +
              (job.canRefresh ? ". Say refresh plugin job." : ". Provider controls unavailable.")
          : "Choose a background job number from the timeline.";
      },
    },
    {
      phrases: ["refresh plugin job"],
      run: () =>
        selectedCall?.canRefresh
          ? change("jobstatus", selectedCall.id)
          : "Select a connected plugin job first.",
    },
    ...(full
      ? [
          {
            phrases: ["select plugin restriction"],
            prefix: "select plugin restriction",
            run: (v: string) => {
              const b = rules[Number(v) - 1];
              pickRule(b?.id ?? "");
              return b ? b.tool + " selected." : "Choose a restriction number.";
            },
          },
          {
            phrases: ["read plugin restrictions"],
            run: () =>
              [
                paused ? "Paused" : "Accepting requests",
                ...rules.map((b) => b.tool + " in " + b.project.slice(0, 8)),
              ].join(". "),
          },
        ]
      : []),
    {
      phrases: ["read plugin requests", "read tool activity"],
      run: () => {
        announced.current=order;
        return ordered.slice(0, 5).map((r,i)=>(i+1)+". "+label(r)).join(". ") ||
        (failed ? "Activity unavailable." : "No plugin calls.");
      },
    },
    {
      phrases: ["select plugin request"],
      prefix: "select plugin request",
      run: (value) => {
        const row = numbered(value);
        if(row===null)return "Requests changed. Say read plugin requests again.";
        select(row?.id ?? "");
        return row ? label(row) : "Choose a pending request number.";
      },
    },
  ]);
  useConfirmedAction(
    "plugin.approve",
    ["allow plugin once"],
    active
      ? {
          revision: active.id,
          confirm: "allow plugin",
          preview: label(active) + ". This can change data or spend credits. Allow once?",
          execute: () => answer(active, "approve"),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.deny",
    ["deny plugin request"],
    active
      ? {
          revision: active.id,
          confirm: "deny plugin",
          preview: label(active) + ". Deny?",
          execute: () => answer(active, "deny"),
        }
      : null,
  );
  if (!visible.length && !message && (threads || approvals)) return null;
  return (
    <section
      className="my-2 max-h-64 shrink-0 space-y-2 overflow-auto rounded-(--surface-radius) border bg-card p-3 text-xs"
      aria-label="Plugin requests"
    >
      <h3 className="font-semibold">Tool calls · {waiting.length} waiting</h3>
      {full && (
        <div className="space-y-1">
          <button
            type="button"
            className="underline"
            onClick={() => void change(paused ? "resume" : "pause")}
          >
            {paused ? "Resume new plugin calls" : "Pause new plugin calls"}
          </button>
          <p className="text-muted-foreground">
            Applies to managed calls on this Mac. Running jobs continue.
          </p>
          {rules.map((b, i) => (
            <div key={b.id}>
              {i + 1}. Blocked · {b.tool === "*" ? "All tools" : b.tool} ·{" "}
              {labels.data?.[0].find((p) => p.id === b.plugin)?.name ?? b.plugin.slice(0, 8)} ·{" "}
              {labels.data?.[1].find((a) => a.id === b.agent)?.name ?? b.agent.slice(0, 8)} ·{" "}
              {b.project.slice(0, 8)}{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void change("unblock", b.id)}
              >
                Remove restriction
              </button>
            </div>
          ))}
        </div>
      )}
      {failed ? <p>Request history unavailable.</p> : !visible.length && <p>No recorded calls.</p>}
      {message && <p role="status">{message}</p>}
      {ordered.map((r, i) => (
        <div
          key={r.id}
          className={"space-y-1 border-t pt-2 " + (selected === r.id ? "bg-muted/60" : "")}
        >
          <div className="break-words">
            <button
              className="text-left"
              aria-pressed={r.id === selected}
              onClick={() => select(r.id)}
            >
              {i + 1}. {label(r)}
            </button>
          </div>
          <p className="text-muted-foreground">
            {new Date(r.at).toLocaleString()} · Project {r.project.slice(0, 8)}
          </p>
          {r.background && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground">Background job</span>
              {r.canRefresh && (
                <Button size="xs" variant="outline" onClick={() => void change("jobstatus", r.id)}>
                  Refresh
                </Button>
              )}
              {r.canCancel && !["Unknown","Cancel requested"].includes(r.state) && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    if (
                      window.confirm(label(r) + ". Request cancellation? Charges may still apply.")
                    )
                      void change("jobcancel", r.id);
                  }}
                >
                  Request cancellation
                </Button>
              )}
              {r.state!=="Unknown" && <span>{controls(r)}</span>}
              {!r.canRefresh && r.state === "Unknown" && (
                <span>Session lost. Check the provider.</span>
              )}
            </div>
          )}
          {full && (
            <details>
              <summary>Restrict access</summary>
              <p>Applies to this agent and project.</p>
              <button
                type="button"
                className="mr-3 underline"
                onClick={() => void change("block", r.id)}
              >
                Block tool
              </button>
              <button
                type="button"
                className="underline"
                onClick={() => void change("blockproject", r.id)}
              >
                Block server
              </button>
            </details>
          )}
          {r.state === "Needs approval" && (
            <>
              <p>May modify data or incur costs. Price unavailable. Expires after 45 seconds.</p>
              <div className="flex gap-2">
                <Button size="xs" variant="outline" onClick={() => void answer(r, "deny")}>
                  Deny
                </Button>
                <Button size="xs" variant="outline" onClick={() => void answer(r, "approve")}>
                  Allow once
                </Button>
              </div>
            </>
          )}
          {r.state === "Unknown" && (
            <p>Check the provider before retrying. Orbit did not repeat this call.</p>
          )}
        </div>
      ))}
    </section>
  );
}
