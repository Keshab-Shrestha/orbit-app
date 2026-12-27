import { runUiTask } from "~/lib/runUiTask";
import { useEffect, useState } from "react";
import { useOrbitApi, type ComputerPerformanceRow } from "../api";
import { Section } from "../ui";

const time = (ms?: number | null) => ms == null ? "Unavailable"
  : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(2)} s`
  : `${Math.floor(ms / 60000)}m ${Math.floor(ms / 1000) % 60}s`;

function rate(ok?: number, total?: number) {
  if (total == null || ok == null) return "Untracked";
  return total === 0 ? "No attempts" : `${ok}/${total} confirmed (${Math.round(ok * 100 / total)}%)`;
}

function History({ active }: { active: string | undefined }) {
  const { computer } = useOrbitApi();
  const [rows, setRows] = useState<readonly ComputerPerformanceRow[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      await runUiTask(async () => {
        const result = await computer.performance?.();
        if (!disposed) { setRows(result); setFailed(!result); }
      }, () => {
        if (!disposed) setFailed(true);
      }, () => {
        if (!disposed) timer = setTimeout(refresh, 15000);
      });
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [computer]);

  if (!rows) return <p>{failed ? "Performance data unavailable." : "Loading performance…"}</p>;
  if (!rows.length) return <p>Activity will appear after your first computer session.</p>;
  const totals = rows.reduce((a,r) => ({
    confirmed: a.confirmed + (r.confirmed ?? 0), instant: a.instant + (r.instant ?? 0),
    reused: a.reused + (r.reused ?? 0), recipes: a.recipes + (r.recipes ?? 0),
  }), { confirmed: 0, instant: 0, reused: 0, recipes: 0 });
  return <div className="mt-3 space-y-2 text-[length:var(--orbit-text-caption)] tabular-nums">
    {failed && <p role="status">Refresh failed. Showing the last available results.</p>}
    <p>Latest {rows.length} sessions · Instant commands {rate(totals.confirmed, totals.instant)} · Recipe replays {rate(totals.reused, totals.recipes)}</p>
    {rows.map(r => {
      const u = r.usage;
      const reason = ({
        HELPER_LOST: "Interrupted · helper disconnected", HELPER_NOT_READY: "Interrupted · helper unavailable",
        CHANNEL_LOST: "Interrupted · connection lost", TAKEOVER: "Stopped by takeover", NATIVE_HALT: "Halt shortcut",
        TIME_CAP: "Time limit", IDLE: "Idle timeout", SUPERSEDED: "Replaced", FINISHED: "Ended by agent",
        DRIVER_CHANGED: "Interrupted · driver changed", DRIVER_FAILED: "Interrupted · driver failed",
        SWITCH_OFF: "Computer use disabled", OWNER_HALT: "Stopped by you",
        HALTED: "Stopped", READ_FAILED: "Interrupted · read failed", CALLER_LOST: "Interrupted · request cancelled",
        TAKEOVER_UNAVAILABLE: "Interrupted · takeover unavailable",
      } as Record<string, string>)[r.stopCode ?? ""];
      const cost = !u ? "Usage unavailable" : u.usd == null ? "Set model prices in Usage" :
        u.usd > 0 && u.usd < 0.0001 ? "< $0.0001" : `$${u.usd.toFixed(4)}`;
      const combined = u?.reportedUsd ?? u?.usd;
      const fields = [
        ...(r.execution ? [
          ["Execution", r.execution.route+" · "+r.execution.result],
          ["Planner calls",r.execution.turns??"Unavailable"],
          ["Combined USD",combined!=null && r.plannerUsd!=null ? "$"+(combined+r.plannerUsd).toFixed(6)+(u?.reportedUsd==null?" estimated":""):"Unavailable"],
        ]:[]),
        ["Through last action",time(r.workMs)], ["Driver",time(r.driverMs)], ["Model wait estimate",time(r.waitMs)],
        ["Linked turns",u?.turns ?? "Unavailable"],
        ["Tokens",u ? `${u.input.toLocaleString()} in · ${u.output.toLocaleString()} out` : "Unavailable"],
        ["Cache",u ? `${u.read.toLocaleString()} read · ${u.write.toLocaleString()} written` : "Unavailable"],
        ...(r.plannerUsd === undefined ? [] : [["Planner USD (additional)", r.plannerUsd == null ? "Unavailable" : `$${r.plannerUsd.toFixed(6)}`]]),
        [r.plannerUsd === undefined ? "Provider-reported USD" : "Main agent USD", u?.reportedUsd == null ? "Unavailable" :
          u.reportedUsd > 0 && u.reportedUsd < 0.0001 ? "< $0.0001" : `$${u.reportedUsd.toFixed(4)}`],
        [r.plannerUsd === undefined ? "Estimated USD" : "Main agent estimate",cost], ["Duplicate writes prevented", r.prevented ?? "Untracked"], ["Instant commands",rate(r.confirmed,r.instant)], ["Recipe replays",rate(r.reused,r.recipes)],
        ["Failed or blocked",r.failed], ["Consecutive repeats",r.repeated ?? "Untracked"], ["Suspected no-ops",r.noop],
        ["Unverified effects",r.unverified], ["Loop stops",r.cycles],
      ];
      return <details key={r.sessionId} className="border-t border-[var(--orbit-border)] pt-2">
        <summary className="cursor-pointer">{new Date(r.startedAt).toLocaleString()} · {r.sessionId.slice(0,8)} · {r.actions} actions · {time(r.elapsedMs)} · {active === r.sessionId ? "Active" : r.ended ? reason ?? "Ended" : "Last observed"}{r.failed ? ` · ${r.failed} failed or blocked` : ""}</summary>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">{fields.map(([k,v]) =>
          <div key={k} className="contents"><dt className="text-[var(--orbit-fg-3)]">{k}</dt><dd>{v}</dd></div>)}</dl>
      </details>;
    })}
    <p className="text-[var(--orbit-fg-3)]">Each task is one session through its last recorded event, including idle time. Wait uses gaps between computer calls in the same provider turn and may include other work. Tokens and costs cover whole linked turns. Provider totals may differ from subscription charges. Shared or missing usage is excluded. Repeats and possible no-ops can be intentional.</p>
  </div>;
}

export function ComputerPerformance({active}: {active: string | undefined}) {
  const { computer } = useOrbitApi();
  const [open,setOpen] = useState(false);
  if (!computer.performance) return null;
  return <Section title="Performance">
    <details onToggle={e=>setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-[length:var(--orbit-text-body)]">Session timing, tokens and action outcomes</summary>
      {open && <History active={active} />}
    </details>
  </Section>;
}
