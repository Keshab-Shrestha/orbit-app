import {runUiTask} from "~/lib/runUiTask";
import {reduceDrawing} from "../../lib/reducedDrawing";
import { openActivity } from "../../orbit/overview/activity";
import { TriangleAlert,Clock } from "lucide-react";
import { useState, useEffect, useSyncExternalStore } from "react";
import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
} from "@orbit/contracts";
import { useEnvironmentScope } from "../../state/session";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { macDesktop } from "../../lib/macDefaults";
import { Button } from "../ui/button";

type Volume = { root: string; free?: number; total?: number; readOnly: boolean; changed: boolean };
export type Report = {
  sampled: number;
  stale: boolean;
  level: string;
  limit: number;
  percent: number | null;
  total: number;
  available: number | null;
  swap: number | null;
  delta: number | null;
  thermal: string;
  lowPower: boolean;
  interactive: boolean;
  volumes: Volume[];
  waiting: number;
  holds: string[];
  deferred: string[];
  processAt: number;
  lastRunAt: number;
  runs: { active: number; queued: number; silent: number };
  workers: { lost: number; stale: number; failed: number; paused: number };
  summary: { processes: number; busy: number; orphans: number; otherEngines: number; stopped: number };
};
type Review = {
  at: number;
  token: string;
  eligible: number;
  bytes: number;
  items: Array<{
    label: string;
    location: string;
    age: number;
    kind: string;
    size: number | null;
    growth: number | null;
  }>;
};
export async function request<T>(action: string, token?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/rag/mac-resources", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, token }),
    cache: "no-store",
    redirect: "error",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? "Files changed or the review expired. Review storage again."
        : "Mac resource information is unavailable.",
    );
  return response.json();
}
function bytes(value?: number | null) {
  if (value == null) return "Unavailable";
  if (value === 0) return "0 B";
  return Math.abs(value) >= 1073741824
    ? (value / 1073741824).toFixed(1) + " GiB"
    : (value / 1048576).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " MiB";
}
function CleanupPreference(){
 const [enabled,set]=useState<boolean>();
 const [error,fail]=useState(false);
 const [saving,save]=useState(false);
 useEffect(()=>{
   const ctrl=new AbortController();
   void request<{enabled:boolean}>("cleanup",undefined,ctrl.signal).then(r=>set(r.enabled),()=>{if(!ctrl.signal.aborted)fail(true);});
   return ()=>ctrl.abort();
 },[]);
 async function update(next:boolean){
   save(true);fail(false);
   await runUiTask(async()=>{
     const response=await fetch("/api/rag/mac-resources",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"cleanup",enabled:next}),redirect:"error"});
     if(!response.ok)throw new Error();
     set((await response.json()).enabled);
   },()=>fail(true),()=>save(false));
 }
 return <div className="py-2 text-xs">
   <label><input type="checkbox" checked={!!enabled} disabled={enabled===undefined||saving} onChange={e=>void update(e.target.checked)}/> Remove old local debug builds and Swift build caches after a verified Orbit update</label>
   <p>Keep the installed app, rollback copy, voice models and backups.</p>
   {error&&<p>Cleanup settings unavailable.</p>}
 </div>;
}
function StorageReview() {
  const [report, setReport] = useState<Review>();
  const [confirm, setConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function review(trash = false) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setConfirm(false);
    try {
      if (trash && report) {
        const { moved, total } = await request<{ moved: number; total: number }>("trash", report.token);
        setMessage(
          "Moved " +
            moved +
            " of " +
            total +
            " logs to Trash." +
            (moved < total ? " Review the remaining files before retrying." : ""),
        );
        setReport(undefined);
      } else setReport(await request<Review>("review"));
    } catch (error) {
      setReport(undefined);
      setMessage(error instanceof Error ? error.message : "Storage review failed.");
    }
    setBusy(false);
  }
  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>Builds, caches, backups and logs</span>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void review()}>
          {busy ? "Working…" : "Review storage"}
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {report && (
        <>
          <p className="text-muted-foreground">
            Known Orbit locations · {new Date(report.at).toLocaleTimeString()}. Size changes compare with your
            previous review. Applications, projects, builds and backups stay in place.
          </p>
          <div className="max-h-72 overflow-auto divide-y">
            {report.items.map((item) => (
              <div key={item.location} className="flex justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p>{item.label}</p>
                  <p className="text-muted-foreground [overflow-wrap:anywhere]">{item.location}</p>
                  {(item.kind === "backup" || item.kind === "build" || item.kind === "temporary") && (
                    <span className="text-muted-foreground">Folder modified {item.age} days ago</span>
                  )}
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  {bytes(item.size)}
                  {item.growth != null && item.growth !== 0 && (
                    <p className="text-muted-foreground">
                      {item.growth > 0 ? "+" : ""}
                      {bytes(item.growth)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
          {report.eligible > 0 ? (
            <div className="space-y-2">
              <p>
                {report.eligible} rotated server trace logs older than 14 days · {bytes(report.bytes)}. Space
                is freed when Trash is emptied.
              </p>
              {confirm ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>Move only these logs to Trash?</span>
                  <Button type="button" size="sm" onClick={() => void review(true)}>
                    Move to Trash
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirm(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setConfirm(true)}
                >
                  Review log cleanup
                </Button>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">
              No rotated trace logs older than 14 days are eligible for cleanup.
            </p>
          )}
        </>
      )}
    </div>
  );
}
function Metric({ label, value, ratio }: { label: string; value: string; ratio: number | null }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-1">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none"
          style={{ width: Math.min(100, Math.max(0, 100 * (ratio ?? 0))) + "%" }}
        />
      </div>
    </div>
  );
}
const observers=new Set<()=>void>();
const empty:{report?:Report;error:boolean}={error:false};
let latest=empty;
let stopReading:(()=>void)|undefined;
function subscribeResource(listener:()=>void){
 observers.add(listener);
 if(observers.size===1){
  const ctrl=new AbortController();
  let timer:number;
  const read=async()=>{
   if(!document.hidden){
    try{
     const report=await request<Report>("status",undefined,ctrl.signal);
     if(ctrl.signal.aborted)return;
     latest={report,error:false};
    }catch{if(ctrl.signal.aborted)return;latest={...latest,error:true}}
    reduceDrawing(!latest.error&&!latest.report?.stale&&!!latest.report&&(latest.report.lowPower||["critical","high"].includes(latest.report.level)));
    observers.forEach(fn=>fn());
   }
   if(!ctrl.signal.aborted)timer=window.setTimeout(read,document.hidden?30000:latest.report?.lowPower||latest.report?.level==="critical"?20000:10000);
  };
  stopReading=()=>{ctrl.abort();window.clearTimeout(timer);latest=empty;reduceDrawing(false)};
  void read();
 }
 return ()=>{observers.delete(listener);if(!observers.size)stopReading?.()};
}
const noop=()=>()=>{};
export function useMacReading(active:boolean){
 return useSyncExternalStore(active?subscribeResource:noop,()=>active?latest:empty,()=>empty);
}
export function PressureAlert(){
 const id=usePrimaryEnvironmentId();
 const permitted=useEnvironmentScope(id,AuthDiagnosticsReadScope);
 const {report,error}=useMacReading(!!id&&permitted&&macDesktop);
 const [snoozed,setSnoozed]=useState<{until:number;level:string}|null>(null);
 const level=report?.level;
 const active=!!report&&!error&&!report.stale&&(level==="high"||level==="critical");
 useEffect(()=>{if(!active)setSnoozed(null)},[active]);
 if(!active||!level||!id||(snoozed&&snoozed.until>Date.now()&&(level===snoozed.level||level==="high")))return null;
 return <div role="status" className="bt-pressure">
 <button type="button" className="min-w-0 text-left" onClick={()=>openActivity("",id)}>
 <strong className="flex gap-1 items-center"><TriangleAlert size={14}/>{level==="high"?"High":"Critical"} Mac pressure</strong>
 <span>{bytes(report.available)} free · {report.percent==null?report.thermal:report.percent+"% CPU"} · Inspect</span>
 </button>
 <button type="button" aria-label="Dismiss this pressure warning for one hour" title="Dismiss for one hour" className="p-1" onClick={()=>setSnoozed({until:Date.now()+3600000,level})}><Clock size={14}/></button>
 </div>;
}
function Readings({ canReview, details }: { canReview: boolean; details: boolean }) {
  const {report,error}=useMacReading(true);
  if (!report)
    return (
      <p className="text-xs text-muted-foreground">
        {error ? "Mac resources unavailable" : "Reading Mac resources…"}
      </p>
    );
  const { available, total, percent, summary, runs, workers } = report;
  const stale = error || report.stale;
  const recent = Date.now() - report.lastRunAt < 60000;
  const measured = Date.now() - report.processAt < 90000;
  const notices = [
    ...report.holds,
    ...(recent && runs.silent ? [runs.silent + " running with no events in 30 minutes"] : []),
    ...(measured && summary.busy ? [summary.busy + " processes with sustained high usage"] : []),
    ...(measured && summary.orphans ? [summary.orphans + " detached processes to review"] : []),
    ...(measured && summary.otherEngines ? [summary.otherEngines + " other Orbit engines detected"] : []),
    ...(workers.lost ? [workers.lost + " workers lost contact"] : []),
    ...(workers.stale ? [workers.stale + " workers without recent progress"] : []),
    ...(workers.failed ? [workers.failed + " workers with a failed last run"] : []),
  ];
  const volumes = report.volumes.filter((v) => v.root === "/" || v.free != null);
  const more = (
    <div className="space-y-2 pt-2">
      <p>
        Swap {bytes(report.swap)}
        {report.delta != null && report.delta !== 0
          ? " (" + (report.delta > 0 ? "+" : "") + bytes(report.delta) + ")"
          : ""}{" "}
        · Thermal state {report.thermal}
        {report.lowPower ? " · Low Power Mode" : ""}
      </p>
      {volumes.map((v) => (
        <Metric
          key={v.root}
          label={
            (v.root === "/" ? "Home disk" : v.root.slice(9)) +
            (v.changed ? " · different volume" : v.readOnly ? " · read-only" : "")
          }
          value={bytes(v.free) + " free"}
          ratio={v.total && v.free != null ? 1 - v.free / v.total : null}
        />
      ))}
      <p className="text-muted-foreground">
        {measured
          ? summary.processes + " Orbit processes · " + summary.stopped + " stopped or defunct"
          : "Process sample pending"}{" "}
        · {workers.paused} manually paused workers
      </p>
      {report.deferred.length > 0 && (
        <p>
          Deferred until capacity returns · {report.deferred.map((id) => id.replaceAll("-", " ")).join(", ")}
        </p>
      )}
      {details && canReview && <><CleanupPreference/><StorageReview /></>}
    </div>
  );
  return (
    <section
      aria-label="Mac resources"
      className="order-first space-y-3 rounded-xl border bg-card px-3 py-3 text-xs sm:px-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="text-sm font-medium">Mac resources</h3>
        <span className="text-muted-foreground">
          {stale
            ? "Reading unavailable"
            : report.level === "normal" && report.limit < 4
              ? "Restoring capacity"
              : report.level[0]?.toUpperCase() + report.level.slice(1) + " pressure"}
          {report.sampled > 0 ? " · " + new Date(report.sampled).toLocaleTimeString() : ""}
        </span>
      </div>
      {!stale && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric
            label="CPU"
            value={percent == null ? "Sampling…" : percent + "%"}
            ratio={percent == null ? null : percent / 100}
          />
          <Metric
            label="RAM available"
            value={bytes(available)}
            ratio={available == null ? null : available / total}
          />
          <Metric
            label="Active agents"
            value={recent ? runs.active + " · limit " + report.limit : "Updating…"}
            ratio={recent && report.limit ? runs.active / report.limit : null}
          />
        </div>
      )}
      {(report.waiting > 0 || (recent && runs.queued > 0) || report.interactive) && (
        <p className="text-muted-foreground">
          {[
            report.interactive ? "Interactive work prioritized" : "",
            recent && runs.queued ? runs.queued + " queued runs" : "",
            report.waiting ? report.waiting + " recent capacity holds" : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {notices.length > 0 && (
        <ul className="space-y-1 text-muted-foreground">
          {notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {details ? (
        more
      ) : (
        <details>
          <summary className="cursor-pointer text-muted-foreground">Storage and background activity</summary>
          {more}
        </details>
      )}
    </section>
  );
}
export function MacResourcePanel({ id, details = false }: { id: EnvironmentId | null; details?: boolean }) {
  const primary = usePrimaryEnvironmentId();
  const inspect = useEnvironmentScope(id, AuthDiagnosticsReadScope);
  const maintain = useEnvironmentScope(id, AuthEnvironmentMaintainScope);
  const write = useEnvironmentScope(id, AuthSettingsWriteScope);
  return macDesktop && id && primary === id && inspect ? (
    <Readings details={details} canReview={maintain && write} />
  ) : null;
}
