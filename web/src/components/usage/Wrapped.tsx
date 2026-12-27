import { useState, useEffect, useMemo } from "react";
import { ChartNoAxesCombined, Download } from "lucide-react";
import { makeWindow, formatTokens, formatUsd } from "@orbit/shared/usageFormat";
import { useUsage } from "../../state/usage";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Modal } from "../../orbit/helpers/Modal";
import { useOrbitQuery, type OrbitApi } from "../../orbit/api";
import { span } from "../../orbit/automations/OperationProgress";

type Work = {
  project: string;
  agent: string;
  started: number;
  ended: number;
  outcome: string;
  verified: boolean;
  intervention: boolean;
  durationMs: number | null;
  delegated: boolean;
  skills: string[];
};
const load = (api: OrbitApi) => api.agents.list();
const cache = "orbit.hidden-intervals.v1";
function intervals(): number[][] {
  try {
    const data = JSON.parse(localStorage.getItem(cache) ?? "[]");
    return Array.isArray(data)
      ? data.filter((a) => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite))
      : [];
  } catch {
    return [];
  }
}
export function VisibilityRecord() {
  useEffect(() => {
    let start = document.hidden ? Date.now() : 0;
    const changed = () => {
      const now = Date.now();
      if (document.hidden) {
        if (!start) start = now;
        return;
      }
      if (start && now - start >= 60000) {
        const values = intervals().filter((v) => v[1]! > now - 366 * 86400000);
        try {
          localStorage.setItem(cache, JSON.stringify([...values.slice(-4095), [start, now]]));
        } catch {}
      }
      start = 0;
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  return null;
}
function groups(rows: Work[], field: (r: Work) => string[]) {
  const result = new Map<string, { count: number; done: number; verified: number }>();
  for (const row of rows) {
    for (const name of new Set(field(row))) {
      const item = result.get(name) ?? { count: 0, done: 0, verified: 0 };
      item.count++;
      if (row.outcome === "completed") {
        item.done++;
        if (row.verified) item.verified++;
      }
      result.set(name, item);
    }
  }
  return [...result]
    .sort((a, b) => b[1].done - a[1].done || b[1].verified - a[1].verified)
    .slice(0, 6);
}
function Ranking({ title, rows }: { title: string; rows: ReturnType<typeof groups> }) {
  return (
    <section className="bt-panel space-y-2">
      <h3 className="font-semibold">{title}</h3>
      {!rows.length ? (
        <p className="text-xs text-muted-foreground">No recorded outcomes</p>
      ) : (
        rows.map(([label, row]) => (
          <div key={label}>
            <div className="bt-toolbar text-xs mb-1">
              <span className="truncate max-w-full">{label}</span>
              <span>
                {row.done}/{row.count} completed · {row.verified} verified
              </span>
            </div>
            <div className="bt-meter">
              <i style={{ width: (100 * row.done) / row.count + "%" }} />
            </div>
          </div>
        ))
      )}
    </section>
  );
}
function Report({ days }: { days: number }) {
  const env = usePrimaryEnvironmentId();
  const window = useMemo(() => makeWindow(days), [days]);
  const selection = useMemo(() => new Set(env ? [env] : []), [env]);
  const { merged, selectedEnvironments, isPending } = useUsage(window, selection);
  const projects = useProjects();
  const agents = useOrbitQuery(["agents"], load);
  const [work, data] = useState<Work[] | null>(),
    [message, say] = useState("");
  const [selected, hover] = useState<number | null>(null);
  const [away] = useState(intervals);
  const start = new Date(window.sinceDay + "T00:00:00").getTime();
  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/rag/intelligence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reportDays: days }),
      signal: ctrl.signal,
      redirect: "error",
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const result = await response.json();
        if (!Array.isArray(result.rows)) throw Error();
        if (!ctrl.signal.aborted) data((result.rows as Work[]).filter((r) => r.started >= start));
      })
      .catch(() => {
        if (!ctrl.signal.aborted) data(null);
      });
    return () => ctrl.abort();
  }, [days, start]);
  const rows = work ?? [];
  const done = rows.filter((r) => r.outcome === "completed");
  const failed = rows.filter((r) => r.outcome === "failed").length;
  const autonomous = done.filter((r) => !r.intervention);
  const longest = Math.max(0, ...autonomous.map((r) => r.durationMs ?? 0));
  const hidden = done.filter((r) => away.some((a) => r.ended >= a[0]! && r.ended < a[1]!)).length;
  const hasUsage = !!selectedEnvironments[0]?.summary && merged.records > 0;
  const cost = !(hasUsage && merged.costQuality.unpricedShare < 1)
    ? "Unavailable"
    : formatUsd(merged.costUsd) + (merged.costQuality.unpricedShare > 0 ? " · partial" : "");
  const tokens = hasUsage ? formatTokens(merged.totalTokens) : "Unavailable";
  const period = window.sinceDay + " – " + window.untilDay;
  const metrics = [
    ["Tokens", tokens],
    ["Estimated cost", cost],
    ["Completed", work ? String(done.length) : "—"],
    ["Failed", work ? String(failed) : "—"],
  ] as const;
  const daily = merged.daily;
  const peak = Math.max(1, ...daily.map((d) => d.totalTokens));
  const point = selected === null ? undefined : daily[selected];
  const buckets = Array.from({ length: days === 7 ? 7 : days === 30 ? 6 : 12 }, () => ({
    done: 0,
    failed: 0,
  }));
  const until = new Date(window.untilDay + "T00:00:00");
  until.setDate(until.getDate() + 1);
  const duration = (until.getTime() - start) / buckets.length;
  for (const r of rows) {
    const bucket = buckets[Math.floor((r.ended - start) / duration)];
    if (bucket && r.outcome !== "provider") bucket[r.outcome === "completed" ? "done" : "failed"]++;
  }
  const max = Math.max(1, ...buckets.map((b) => b.done + b.failed));
  function download() {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 680;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const bg = ctx.createLinearGradient(0, 0, 1200, 680);
    bg.addColorStop(0, "#121211");
    bg.addColorStop(1, "#332617");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1200, 680);
    ctx.strokeStyle = "#977542";
    ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.ellipse(1060, 100, 135 + i * 48, 56 + i * 18, -0.4, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.fillStyle = "#f1c587";
    ctx.font = "600 53px system-ui";
    ctx.fillText("Orbit Wrapped", 74, 100);
    ctx.font = "28px system-ui";
    ctx.fillText(period, 75, 152);
    metrics.forEach(([label, value], i) => {
      const x = 76 + (i % 2) * 550,
        y = 272 + Math.floor(i / 2) * 160;
      ctx.fillStyle = "#dfcaaa";
      ctx.font = "30px system-ui";
      ctx.fillText(label, x, y);
      ctx.fillStyle = "#fff8ee";
      ctx.font = "600 56px system-ui";
      ctx.fillText(value, x, y + 64, 480);
    });
    ctx.font = "23px system-ui";
    ctx.fillText("Primary machine  ·  Usage and recorded agent outcomes", 76, 615);
    canvas.toBlob((blob) => {
      if (!blob) {
        say("Export unavailable");
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "Orbit-" + window.untilDay + "-" + days + "d.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      say("PNG requested · no names or chat content included");
    });
  }
  return (
    <div className="space-y-3 text-xs">
      <div
        className="bt-panel space-y-4"
        style={{
          background: "radial-gradient(ellipse at top right,var(--bt-tint),var(--bt-surface))",
        }}
      >
        <div className="bt-toolbar">
          <h3 className="font-semibold text-[var(--bt-accent)]">{period} · Primary machine</h3>
          <button
            type="button"
            className="bt-action"
            disabled={isPending || work === undefined || (!hasUsage && !work?.length)}
            onClick={download}
          >
            <Download size={13} />
            Save summary PNG
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {metrics.map(([k, v]) => (
            <div key={k}>
              <p className="text-muted-foreground text-xs">{k}</p>
              <strong className="text-lg tabular-nums">{v}</strong>
            </div>
          ))}
        </div>
        {message && <p role="status">{message}</p>}
        {hasUsage ? (
          <>
            <div className="flex h-16 items-end" aria-hidden>
              {daily.map((d, i) => (
                <div
                  key={d.day}
                  className="flex-1 hover:opacity-80 bg-[var(--bt-accent)]"
                  style={{
                    height: Math.max(1, (d.totalTokens / peak) * 100) + "%",
                    opacity: selected === null || selected === i ? 1 : 0.42,
                  }}
                  onMouseEnter={() => hover(i)}
                />
              ))}
            </div>
            {daily.length > 1 && (
              <input
                className="w-full accent-[var(--bt-accent)]"
                type="range"
                aria-label="Inspect daily token use"
                min={0}
                max={daily.length - 1}
                value={selected ?? daily.length - 1}
                onChange={(e) => hover(e.target.valueAsNumber)}
              />
            )}
            <p>
              {point
                ? point.day + " · " + formatTokens(point.totalTokens) + " tokens"
                : "Daily token usage"}
            </p>
            <h4>Most used models by record count</h4>
            {[...merged.models]
              .sort((a, b) => b.records - a.records)
              .slice(0, 5)
              .map((m) => (
                <div className="bt-toolbar" key={m.provider + ":" + m.model}>
                  <span>
                    {m.model} · {m.provider}
                  </span>
                  <span>
                    {m.records} records · {formatTokens(m.totalTokens)} tokens
                  </span>
                </div>
              ))}
          </>
        ) : (
          <p>{isPending ? "Loading usage…" : "No usage available for this period."}</p>
        )}
      </div>
      {!work ? (
        <p>{work === null ? "Agent outcomes unavailable." : "Loading agent outcomes…"}</p>
      ) : (
        <>
          <section className="bt-panel space-y-3">
            <h3>Agent work · {rows.length} closed assignments</h3>
            <p>
              {rows.filter((r) => r.delegated).length} delegated subtasks ·{" "}
              {rows.filter((r) => r.outcome === "provider").length} provider interruptions
            </p>
            <p>
              {autonomous.length} completed without recorded intervention · Longest{" "}
              {longest ? span(longest) : "—"}
            </p>
            <p>
              {away.some((v) => v[1]! >= start)
                ? hidden + " completed while Orbit was hidden"
                : "No recorded time away"}{" "}
              · Based on hidden windows of at least a minute since this update.
            </p>
            <div className="flex h-16 items-end gap-1">
              {buckets.map((b, i) => (
                <div
                  className="flex-1"
                  key={i}
                  title={
                    new Date(start + i * duration).toLocaleDateString() +
                    " · " +
                    b.done +
                    " completed · " +
                    b.failed +
                    " failed"
                  }
                >
                  <div className="bg-destructive" style={{ height: (b.failed / max) * 64 }} />
                  <div className="bg-[var(--bt-accent)]" style={{ height: (b.done / max) * 64 }} />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Completed in gold · Failed in red · Oldest to newest
            </p>
            <p className="text-xs text-muted-foreground">
              Based on up to 5,000 recent assignments started in the period from active projects and
              chats. Usage totals cover all metered work. Estimates exclude unpriced records.
            </p>
          </section>
          <Ranking
            title="Projects by completed work"
            rows={groups(rows, (r) => [
              projects.find((p) => p.environmentId === env && p.id === r.project)?.title ??
                r.project,
            ])}
          />
          <Ranking
            title="Agent outcomes"
            rows={groups(rows, (r) => [
              agents.data?.find((a) => a.id === r.agent)?.name ?? r.agent,
            ])}
          />
          <Ranking title="Outcomes with reported skills" rows={groups(rows, (r) => r.skills)} />
        </>
      )}
    </div>
  );
}
export function Wrapped() {
  const [open, show] = useState(false),
    [days, choose] = useState(7);
  const env = usePrimaryEnvironmentId();
  if (!env) return null;
  return (
    <>
      <button className="bt-action" type="button" onClick={() => show(true)}>
        <ChartNoAxesCombined size={14} />
        Wrapped
      </button>
      {open && (
        <Modal title="Orbit Wrapped" variant="drawer" wide onClose={() => show(false)}>
          <div className="pb-3">
            <div className="bt-choice">
              {[
                [7, "Week"],
                [30, "Month"],
                [365, "Year"],
              ].map(([n, label]) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={n === days}
                  onClick={() => choose(Number(n))}
                >
                  {label} · {n}d
                </button>
              ))}
            </div>
          </div>
          <Report key={env + ":" + days} days={days} />
        </Modal>
      )}
    </>
  );
}
