import {macDesktop} from "../../lib/macDefaults";
import {WorkerHandoff} from "./SharedActivity";
import {usePublishWorkerContext} from "../voice/workerContext";
import {WorkerRecovery} from "./WorkerRecovery";
import { flushSync } from "react-dom";
import { ProcessFinder } from "./ProcessFinder";
import {useActivity} from "./activity";
import { getVoiceRuntime } from "../voice/voiceRuntime";
import { useNarration } from "../voice/narration";
import {
  availableWorkerActions,pluginProgress,workerCatalog,
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type InternalWorker,
  type WorkerControl,
  type WorkerControlResult,
} from "@orbit/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useWorkerSnapshot } from "./useWorkerSnapshot";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Card, Section, StatusDot } from "../ui";
import { currentVoiceAction,useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";

const size = 5;
const time = (stamp: number) => new Date(stamp).toLocaleString();
function status(w: InternalWorker) {
  if (w.id === "fleet-admission") return w.paused ? "Starts paused" : w.running ? "Reserving" : "Enabled";
  if (w.mode === "process") {
    if (w.contactLost) return "Host unresponsive";
    if (w.events[0]?.kind === "disconnected") return "Connection lost";
    if (w.events[0]?.kind === "stopping") return "Stopping";
    if (w.transition === "unverified") return "Signal unverified";
    if (w.transition) return w.transition === "pausing" ? "Pausing" : "Resuming";
    if (w.running && w.paused) return "Paused";
    if (w.running && w.providerRole === "starts") return "Enabled";
    if (w.running && w.progressStale) return "Progress stale";
    if(w.running&&w.progress){
      if(w.progress.value===pluginProgress.waiting)return "Waiting";
      if(w.progress.value===pluginProgress.idle)return "Idle";
      return "Running · "+w.progress.value+"%";
    }
    return w.running
      ? "Running"
      : w.outcome === "failed"
        ? "Failed"
        : w.outcome === "completed"
          ? "Completed"
          : "Stopped";
  }
  if (w.paused) return w.running ? "Finishing then paused" : "Paused";
  if (w.mode === "request") {
    if (w.running) return (w.active ?? 1) + " active";
    return w.outcome === "failed" ? "Failed" : "Ready";
  }
  if (w.running) return w.mode === "listener" ? "Monitoring" : "Checking";
  if (w.outcome === "failed") return "Failed";
  if (w.mode === "listener") return w.lastFinish === null ? "Starting" : "Stopped";
  return "Scheduled";
}
export function needsAttention(w: InternalWorker) {
  return (
    w.contactLost || w.progressStale ||
    w.transition === "unverified" ||
    status(w) === "Failed" ||
    status(w) === "Connection lost" ||
    (w.mode === "listener" && status(w) === "Stopped")
  );
}
function childScope(w:InternalWorker) {
  if (!w.running) return "Instance ended. Child status unavailable.";
  if (w.groupChildren===undefined || !w.groupSampleAt) return "Child count unavailable.";
  const stale=w.contactLost || Date.now()-w.groupSampleAt>30000;
  return (stale?"Last reported ":"")+(w.groupChildren===31?"31+":w.groupChildren)+" "+
    (w.remoteActions?"provider-reported children":"other processes in this group")+" · "+time(w.groupSampleAt);
}
function visibility(w:InternalWorker) {
  if(!macDesktop||w.mode!=="process"||w.providerRole)return "";
  if (w.remoteActions && w.running && !w.contactLost && w.groupChildren === undefined)
    return "Limited visibility · Only this job is controlled. ";
  const unknown=w.contactLost||!w.running||w.groupChildren===undefined||!w.groupSampleAt||Date.now()-w.groupSampleAt>30000;
  return unknown?"Limited visibility · Child state unknown. No individual child controls. ":
    "Limited visibility · Group count only. No individual child controls. ";
}
function detail(w: InternalWorker) {
  if (w.providerRole && w.running) {
    if (w.contactLost) return "Last contact " + time(w.lastContact ?? w.lastStart!);
    if (w.providerRole === "starts") return w.paused ? "Resume before sending new requests" : "Pause new requests while current turns finish";
    return "Active Orbit turn · Observed " + time(w.lastStart!);
  }
  if (w.mode === "process")
    return (
      (w.remoteActions ? "Remote plugin job · " : w.cooperative ? "Plugin checkpoint controls · " : "Local MCP process · ") +
      visibility(w)+childScope(w)+" · "+
      (w.running?(w.progress?"Plugin update "+time(w.progress.at)+" · ":"Host status only · "):"") +
      (w.lastFinish !== null
        ? "Last update " + time(w.lastFinish)
        : "Started " + time(w.lastStart!) + (w.lastContact ? " · Host contact " + time(w.lastContact) : ""))
    );
  if (w.id === "fleet-admission") return "Shared four-run limit · active work continues while starts are paused";
  if (w.mode === "request") {
    const last =
      w.lastFinish === null
        ? "No requests yet"
        : "Last request " + w.outcome + " " + time(w.lastFinish);
    return "MCP apps · " + last;
  }
  const policy = w.mode === "listener" ? "Protected service" : "Scheduled checks";
  if (w.running && w.lastStart !== null) return policy + " · Started " + time(w.lastStart);
  return (
    policy +
    (w.lastFinish === null
      ? " · No checks yet"
      : " · Last check " + w.outcome + " " + time(w.lastFinish))
  );
}

export function InternalWorkers({
  pluginActivity = false,
  environmentId,
  machine,
}: {
  pluginActivity?: boolean | "providers";
  environmentId: EnvironmentId | null;
  machine: string;
}) {
  const read = useEnvironmentScope(environmentId, AuthDiagnosticsReadScope);
  const maintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const unavailable = !environmentId
    ? "Connect a machine to see its workers."
    : !read
      ? "Diagnostics permission required."
      : null;
  useVoiceActions(
    unavailable
      ? [
          {
            phrases: [
              "read workers",
              "read internal workers",
              "show plugin activity",
              "show plugin operations",
              "show workers",
              "show internal workers",
              "open internal workers",
              "open workers",
            ],
            run: () => unavailable,
          },
        ]
      : [],
  );
  return (
    <Section
      title="Processes and workers"
      action={<span className="truncate text-xs text-muted-foreground">{machine}</span>}
    >
      {unavailable || !environmentId ? (
        <p className="text-sm text-muted-foreground">{unavailable}</p>
      ) : (
        <ConnectedWorkers
          pluginActivity={pluginActivity}
          key={environmentId}
          environmentId={environmentId}
          machine={machine}
          canControl={maintain && operate}
        />
      )}
    </Section>
  );
}

function ConnectedWorkers({
  pluginActivity,
  environmentId,
  machine,
  canControl,
}: {
  pluginActivity: boolean | "providers";
  environmentId: EnvironmentId;
  machine: string;
  canControl: boolean;
}) {
  const { rows, failed, refresh, update, lastContact } = useWorkerSnapshot(environmentId);
  const section=useActivity()?.section;
  const finder=section==="processes"||!!section?.startsWith("task:");
  const control = useAtomCommand(serverEnvironment.controlWorker, { reportFailure: false });
  const apply = async (input: WorkerControl) => {
    if (
      document.hidden || failed || !canControl ||
      ![
        AuthEnvironmentMaintainScope,
        AuthDiagnosticsReadScope,
        AuthOrchestrationOperateScope,
      ].every((scope) => readEnvironmentScope(environmentId, scope))
    )
      return null;
    const result = await control({ environmentId, input }).catch(()=>null);
    const receipt = !result||result._tag === "Failure" ? null : result.value;
    if (!input.review) {
      if(receipt)update(input.id, receipt.worker);
      // A lost reply can mean the owner already accepted the request.
      // Refresh by reading only, never by retrying the operation.
      void refresh();
    }
    return receipt;
  };
  return (
    <WorkerList key={section??"default"} initialFinder={finder}
      environmentId={environmentId}
      pluginActivity={pluginActivity}
      machine={machine}
      rows={rows}
      failed={failed}
      refresh={refresh}
      lastContact={lastContact}
      canControl={canControl && !failed}
      apply={apply}
    />
  );
}

export function WorkerList({
  initialFinder=false,
  environmentId,
  pluginActivity = false,
  machine,
  rows,
  failed,
  lastContact,
  refresh,
  canControl,
  apply,
}: {
  initialFinder?:boolean;
  environmentId?: EnvironmentId;
  machine: string;
  pluginActivity?: boolean | "providers";
  rows: readonly InternalWorker[] | null;
  failed: boolean;
  lastContact?: number | undefined;
  refresh: () => Promise<void>;
  canControl: boolean;
  apply: (input: WorkerControl) => Promise<WorkerControlResult | null>;
}) {
  const [finder,setFinder]=useState(initialFinder);
  const [history, showHistory] = useState(false);
  const [watching, watch] = useState<string | null>(null);
  const level = useNarration();
  const followed = rows?.find((w) => w.id === watching);
  const latest = followed?.events[0];
  const changeKey = latest && JSON.stringify([watching, latest.at, latest.kind]);
  const previous = useRef<{ id: string; key: string } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = followed && changeKey ? { id: followed.id, key: changeKey } : null;
    if (!followed || !latest || !before || before.id !== followed.id || before.key === changeKey)
      return;
    if (
      level === "Silent" ||
      document.hidden ||
      (level === "Essential" && latest.kind !== "failed" && latest.kind !== "stopped")
    )
      return;
    getVoiceRuntime()?.announce(machine + ". " + followed.name + " " + latest.kind + ".");
  }, [followed, latest, changeKey, level, machine]);
  useEffect(
    () => () => {
      if (watching) getVoiceRuntime()?.stopNarration();
    },
    [watching],
  );

  const [page, setPage] = useState(0);
  const [selected, select] = useState<string | null>(null);
  const [receipt, report] = useState("");
  const [review, setReview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [group, setGroup] = useState<
    "all" | "providers" | "plugins" | "paused" | "attention" | "periodic" | "listener"
  >(pluginActivity === "providers" ? "providers" : pluginActivity ? "plugins" : "all");
  const all = rows ?? [];
  const slots = all.find(w => w.teamCapacity)?.teamCapacity;
  const gate=all.find(w=>w.id==="fleet-admission");
  const capacity = failed || !slots ? "Team capacity unavailable" :
    [slots.fleet === "offline" ? "Slot service offline · new starts held" :
      slots.fleet === "enrolling" ? "Waiting for other coordinators" :
      slots.used + " of " + slots.limit + (slots.fleet ? " shared slots in use" : " team slots in use"),
      slots.fleet && slots.local + " on this coordinator",
      gate?.paused && "New starts paused",
      slots.waiting + " waiting for a slot",
      slots.pending + " awaiting launch confirmation"].filter(Boolean).join(" · ");
  const members = failed || slots?.fleet==="offline" ? [] : slots?.coordinators ?? [];
  const memberStatus = members.map(({name,used,age}) => name+" · "+used+
    (used===1?" slot":" slots")+" · "+(age===null?"Waiting for contact":age>20?"Last contact "+age+" seconds ago":"Connected"));
  const pluginWorker = (w:InternalWorker) => w.mode==="process" ||
    (w.mode==="request" && w.id!=="fleet-admission") || w.id.startsWith("remote-adapter-");
  function processKind(w: InternalWorker) {
    if (!macDesktop) return pluginWorker(w) ? "Plugin " + w.mode : w.mode;
    if (w.providerRole) return "Provider";
    if (w.mode === "process") return w.remoteActions ? "Remote job" : "Plugin";
    if (w.mode === "listener") return "Listener";
    if (w.mode === "request") return "Operation";
    return "Worker";
  }
  const issues = all.filter((w) => w.paused || needsAttention(w));
  const workers = all.filter((w) =>
    group === "providers" ? !!w.providerRole && w.running : group === "attention"
      ? issues.includes(w)
      : group === "periodic" || group === "listener"
        ? w.mode === group
        : group === "plugins"
          ? pluginWorker(w)
          : group === "paused"
            ? w.paused
            : true,
  );
  const pages = Math.max(1, Math.ceil(workers.length / size));
  const current = Math.min(page, pages - 1);
  const start = current * size;
  const visible = workers.slice(start, start + size);
  const spokenOrder=useRef<string|null>(null);
  const workerOrder=JSON.stringify([environmentId,group,workers.map(w=>[w.id,w.mode==="process"?w.lastStart:null])]);
  const orderChanged=()=>spokenOrder.current!==null&&spokenOrder.current!==workerOrder;
  const changedNotice="The worker list changed. Say read workers again before selecting a number.";
  const item = visible.find((w) => w.id === selected);
  const paused = workers.filter((w) => w.paused).length;
  const summary = failed
    ? lastContact ? "Offline · Last seen " + new Date(lastContact).toLocaleString() + ". Refresh before controlling workers." : "Worker status unavailable. Try refreshing."
    : !rows
      ? "Loading workers…"
      : !workers.length
        ? group === "attention"
          ? "No paused or unhealthy workers."
          : group === "paused"
            ? "No paused workers."
            : group === "plugins"
              ? "No plugin operations reported."
              : "No workers reported."
        : workers.length +
          " workers · " +
          paused +
          " paused · " +
          workers.filter(needsAttention).length +
          " need attention";
  const describe = (w: InternalWorker) => [w.name, status(w), detail(w)].join(". ");
  const choose = (w?: InternalWorker) => {
    setFinder(false);
    setReview(null);
    showHistory(false);
    select(w?.id ?? null);
    report("");
    if (!w) return "Choose a worker number from the list.";
    const source = workers.includes(w) ? workers : all;
    if (source === all) setGroup("all");
    setPage(Math.floor(source.indexOf(w) / size));
    requestAnimationFrame(() =>
      document
        .querySelector("[data-orbit-workers] [aria-pressed=true]")
        ?.scrollIntoView({ block: "nearest" }),
    );
    return describe(w);
  };
  const go = (next: number) => {
    setReview(null);
    showHistory(false);
    select(null);
    report("");
    setPage(next);
    return "Worker page " + (next + 1) + " of " + pages + ". Say read workers.";
  };
  const filter = (next: typeof group) => {
    setFinder(false);
    go(0);
    setGroup(next);
    document.getElementById("internal-workers")?.scrollIntoView({ block: "start" });
    return (
      (next === "providers" ? "Provider controls" : next === "attention"
        ? "Worker issues"
        : next === "periodic"
          ? "Periodic workers"
          : next === "listener"
            ? "Listeners"
            : next === "plugins"
              ? "Plugin operations"
              : next === "paused"
                ? "Paused workers"
                : "All workers") +
      " on " +
      machine +
      ". Say read workers."
    );
  };
  const follow = (row: InternalWorker | null) => {
    watch(row?.id ?? null);
    return row
      ? "Following " + row.name + " while Activity is open. Narration is " + level + "."
      : "Stopped following.";
  };
  const historyText = (w: InternalWorker) =>
    w.events.map((event) => event.kind + " " + time(event.at)).join(". ");
  const processItem = item?.mode === "process";
  const action = processItem ? "stop" : item?.paused ? "resume" : "pause";
  const preview =
    item &&
    machine +
      ". " +
      item.name +
      ". " +
      (item.id==="fleet-admission"
        ? item.paused ? "Resume new assignments on this coordinator?" : "Pause new assignments here? Active jobs continue and keep their slots."
        : item.id.startsWith("remote-adapter-")
          ? item.paused ? "Resume polling the remote provider?" : "Pause status updates? Remote work continues."
        : item.remoteActions
          ? !item.running ? "Remote job history." : item.remoteActions.includes("stop")
            ? review ? "Stop this job on the remote provider? Work already performed may remain." : "Remote job · " + item.remoteActions.join(" · ")
            : "Remote job. " + (item.remoteActions.length ? "Available controls: " + item.remoteActions.join(", ") : "Read only.")
        : processItem
        ? item.running
          ? "Stop this local plugin instance? Active tool calls may fail. A provider can start a new instance."
          : "This instance is no longer controllable."
        : item.id === "plugin-session-loading"
          ? item.paused
            ? "Allow new provider sessions to load enabled and trusted plugins?"
            : "Omit external plugins from new provider sessions until resumed, including after a restart? Existing sessions keep their tools."
          : item.mode === "request"
            ? item.paused
              ? "Allow new requests from MCP apps on this machine? Existing permissions still apply."
              : "Reject new requests of this kind for all MCP apps on this machine until resumed, including after a restart? Active requests finish."
            : item.paused
              ? "Resume on the next scheduled check? Due work may start."
              : "Pause scheduled checks for everyone on this machine until resumed, including after a restart? Current work and event handlers continue.");
  const signal = item?.paused ? "resume" : "pause";
  const signalLabel = item?.paused ? "Resume" : "Pause";
  const signalPreview =
    machine +
    ". " +
    item?.name +
    ". " +
    signalLabel +
    (item?.providerRole === "starts" ? item.paused ? " new turns for this provider?" : " new turns? Current turns continue. Requests sent while paused will need a retry." : item?.remoteActions ? " this job on the remote provider? Wait for provider confirmation." : item?.cooperative
      ? " this plugin at its own checkpoint? Wait for its acknowledgement."
      : " the local process group? This affects attached children. Active calls may time out.");
  const waitingForChange = useRef<{ id: string; revision: string } | null>(null);
  const decision = useRef<{key:string;id:string}|null>(null);
  const workerScope=JSON.stringify([environmentId,machine,item?.id,item?.revision,canControl,failed]);
  const currentScope=useRef(workerScope);
  const preparing=useRef(false);
  useLayoutEffect(()=>{
    currentScope.current=workerScope;
    decision.current=null;
    return ()=>{currentScope.current="";decision.current=null};
  },[workerScope]);
  const permitted=(w: InternalWorker)=>availableWorkerActions(w,canControl && !failed && w.decisionProtocol===1 && !w.contactLost);
  // Resolve only the owner we just selected. The mounted worker still owns
  // the preview, decision ticket, explicit confirmation and execution.
  const reviewFromFinder=(worker:InternalWorker,verb:"pause"|"resume"|"stop")=>{
    if(!permitted(worker).includes(verb))return worker.name+". "+verb+" unavailable.";
    const expected=JSON.stringify([environmentId,machine,worker.id,worker.revision,canControl,failed]);
    flushSync(()=>{setFinder(false);choose(worker)});
    if(currentScope.current!==expected)return "Worker changed. Read worker controls again.";
    const reviewAction=currentVoiceAction(verb==="stop"?"stop selected plugin process":verb+" it");
    return reviewAction?reviewAction():"Review unavailable. Say read worker controls.";
  };
  const prepare = async (requested:WorkerControl["action"]) => {
    if (!item || !permitted(item).includes(requested) || preparing.current || locked.current) return false;
    preparing.current=true;
    decision.current=null;
    const result = await apply({id:item.id,revision:item.revision,action:requested,review:true}).catch(()=>null);
    preparing.current=false;
    if(currentScope.current!==workerScope) return false;
    if (result?.status!=="preview" || !result.decision) {report("Refresh workers and try again.");return false;}
    decision.current={key:JSON.stringify([workerScope,requested]),id:result.decision};
    return true;
  };
  const change = async (requested: WorkerControl["action"] = action) => {
    if (!item || currentScope.current!==workerScope || !permitted(item).includes(requested) || locked.current)
      return "Control unavailable.";
    setReview(null);
    locked.current = true;
    setBusy(true);
    const ticket = decision.current;
    decision.current=null;
    const result = ticket?.key !== JSON.stringify([workerScope,requested]) ? null :
      await apply({ id: item.id, revision: item.revision, action: requested, decision:ticket.id }).catch(
      () => null,
    );
    locked.current = false;
    setBusy(false);
    const message =
      result?.status === "applied" && result.worker
        ? item.name + ". " + status(result.worker) + "."
        : result?.status === "storage-error"
          ? "Could not save the worker policy. Check machine storage and permissions."
          : result
            ? "Worker state changed or unavailable. Review again."
            : "Could not verify the change. Refresh workers.";
    if (result?.status === "applied" && result.worker?.mode === "process")
      waitingForChange.current = { id: result.worker.id, revision: result.worker.revision };
    if(currentScope.current!==workerScope)return "Target changed. Check the original machine for the result.";
    report(message);
    return message;
  };
  const editable =
    canControl && !failed &&
    item?.decisionProtocol === 1 &&
    item.mode !== "listener" &&
    (!processItem || (item.running && !item.contactLost && status(item) !== "Stopping")) &&
    !busy;

  useEffect(() => {
    if (item?.contactLost || !item) report("");
    const pending = waitingForChange.current;
    if (!pending) return;
    const updated = rows?.find((row) => row.id === pending.id);
    if (!updated || updated.revision === pending.revision) return;
    waitingForChange.current = null;
    if (updated.id === selected && !updated.contactLost) report(updated.name + ". " + status(updated) + ".");
  }, [rows, selected, item]);
  const allowedActions = item ? permitted(item) : [];
  usePublishWorkerContext(!finder&&item?{
    name:item.name,machine,status:failed?"Status unavailable":status(item),
    controls:failed?"Say refresh workers.":editable&&allowedActions.length
      ?"Review with "+allowedActions.map(verb=>"“"+verb+" it”").join(" or ")+"."
      :"Say read worker controls or read worker history."
  }:null);
  const actionable = editable && allowedActions.includes(action);
  const suspendable = editable && processItem && allowedActions.includes(signal);
  useConfirmedAction(
    "plugin.signal",
    [signal+" it",signal + " plugin process", signal + " selected plugin process", ...(item?.remoteActions ? [signal+" remote job"] : [])],
    suspendable
      ? {
          revision: JSON.stringify([workerScope, signal]),
          prepare:()=>prepare(signal),
          preview: signalPreview,
          confirm: (item.remoteActions ? "remote job " : "plugin process ") + signal,
          execute: () => change(signal),
        }
      : null,
  );
  const stopKey =
    editable && allowedActions.length ? workerScope : null;
  useEffect(() => {
    setReview(null);
  }, [stopKey]);
  useConfirmedAction(
    "worker.schedule",
    processItem
      ? ["stop it", "stop plugin process", "stop selected plugin process", ...(item?.remoteActions ? ["stop remote job"] : [])]
      : [action+" it",action + " worker", action + " selected worker", ...(item?.id==="fleet-admission" ? [action+" shared scheduling",action+" fleet scheduling"] : [])],
    actionable && preview
      ? {
          revision: workerScope,
          prepare:()=>prepare(action),
          preview:item.remoteActions ? machine+". "+item.name+". Stop this job on the remote provider? Work already performed may remain." : preview,
          confirm: item.remoteActions ? "remote job stop" : processItem ? "plugin process stop" : "worker " + action,
          execute: change,
        }
      : null,
  );
  useVoiceTarget(
    JSON.stringify([
      machine,
      selected,
      current,
      canControl,
      finder,group,workers.map((w) => [w.id, w.revision]),
    ]),
  );
  useVoiceActions(macDesktop && !finder && item && visibility(item)?[{
    phrases:["stop this child","stop unreported child","pause this child","read child controls"],
    run:()=>visibility(item)+"Parent unchanged."
  }]:[]);
  useVoiceActions([
    ...(environmentId?[{phrases:["show processes","open process finder",...(finder?[]:["show all processes"])],run:()=>{setFinder(true);go(0);document.getElementById("internal-workers")?.scrollIntoView();return "Process finder on "+machine+". Say read processes or find process followed by a name."}},
      ...(finder?[{phrases:["close process finder"],run:()=>{setFinder(false);return "Process finder closed.";}}]:[])]:[]),
    {
      phrases: ["show provider controls", "show provider jobs"],
      run: () => filter("providers"),
    },
    {
      phrases: ["show plugin activity", "show plugin operations", "show remote jobs"],
      run: () => filter("plugins"),
    },
    { phrases: ["show unhealthy workers", "show worker issues"], run: () => filter("attention") },
    { phrases: ["show listeners"], run: () => filter("listener") },
    { phrases: ["show periodic workers"], run: () => filter("periodic") },
    {
      phrases: ["is everything healthy", "read worker health"],
      run: () =>
        failed || !rows
          ? summary
          : issues.length
            ? issues.map(describe).join(". ")
            : "No paused or unhealthy workers reported on " + machine,
    },
    { phrases: ["show paused workers"], run: () => filter("paused") },
    {
      phrases: ["show workers", "open workers", "show internal workers", "open internal workers"],
      run: () => filter("all"),
    },
    {
      phrases: ["inspect shared scheduling","show shared scheduling","inspect fleet scheduling","show fleet scheduling"],
      run: () => gate ? choose(gate)+". "+capacity : "This coordinator uses local scheduling.",
    },
    {
      phrases: ["read coordinators","read coordinator status","who holds the slots"],
      run: () => [capacity,...memberStatus].join(". "),
    },
    {
      phrases: ["read team capacity", "read team slots", "read assignment queue"],
      run: () => machine + ". " + capacity,
    },
    {
      phrases: ["read workers", "read internal workers", "list workers"],
      run: () => {
        spokenOrder.current=workerOrder;
        return [
          machine,
          summary,
          ...visible.map((w, i) => start + i + 1 + ". " + w.name + ". " + status(w)),
        ].join(". ");},
    },
    {
      phrases: ["list worker commands","list plugin commands"],
      run: () => item ? workerCatalog(item,canControl && !failed && item.decisionProtocol===1 && !item.contactLost).map(c=>c.action).join(", ") : "Select a worker first.",
    },
    {
      phrases: ["read plugin controls", "read worker controls","what can i do with it"],
      run: () =>
        !item
          ? "Select a worker first."
          : visibility(item)+(failed || item.contactLost
            ? "Contact lost. Refresh workers before requesting a change."
          : !canControl||item.decisionProtocol!==1
            ? "Read only."
            : item.mode === "listener"
              ? "Protected listener. Read history or follow worker."
              : !editable
                ? status(item) + ". Read history."
                : item.remoteActions
                  ? allowedActions.length ? allowedActions.map(a=>a+" remote job").join(", ") : "Remote job is read only."
                : processItem
                  ? (suspendable ? signalLabel + " plugin process, or " : "") +
                    (item.cooperative
                      ? "stop plugin process. Pause and resume wait for the plugin. Stop affects the process group."
                      : "stop plugin process. Attached children share this control.")
                  : action + " worker. " + preview),
    },
    {
      phrases: ["read remote jobs"],
      run: () => {
        spokenOrder.current=workerOrder;
        const jobs = workers.flatMap((w, i) => w.remoteActions ? [String(i + 1) + ". " + describe(w)] : []);
        if(jobs.length>6)return jobs.slice(0,6).join(". ")+". "+(jobs.length-6)+" more. Say find process followed by a provider name.";
        return jobs.length ? jobs.join(". ") : "No remote jobs in this view. Say show remote jobs.";
      },
    },
    {
      phrases: ["select remote job"],
      prefix: "select remote job",
      run: (value) => {
        if(orderChanged())return changedNotice;
        const target = value.trim().replace(/[.!?]$/, "").toLowerCase();
        if (target && !/^\d+$/.test(target)) {
          const matches = workers.filter((worker) => worker.remoteActions && worker.running &&
            worker.name.toLowerCase().split(" · ").some((part) => part === target));
          if (matches.length !== 1) {
            choose();
            return matches.length ? "Several jobs match. Say read remote jobs and select a number."
              : "No active job with that name in this view. Say read remote jobs.";
          }
          return choose(matches[0]);
        }
        const row = workers[Number(target) - 1];
        return choose(row?.remoteActions ? row : undefined);
      },
    },
    {
      phrases: ["read plugin activity", "read plugin operations"],
      run: () => {
        const plugins = all.filter((w) => pluginWorker(w));
        return plugins.length ? plugins.map(describe).join(". ") : "No plugin operations reported.";
      },
    },
    {
      phrases: ["refresh workers"],
      run: async () => {
        await refresh();
        return "Say read workers for the latest status.";
      },
    },
    {
      phrases: ["select plugin process"],
      prefix: "select plugin process",
      run: (value) => {
        if(orderChanged())return changedNotice;
        const row = workers[Number(value.match(/^(\d+)[.!?]?$/)?.[1]) - 1];
        return choose(row?.mode === "process" ? row : undefined);
      },
    },
    {
      phrases: ["select worker"],
      prefix: "select worker",
      run: (value) => {
        const raw = value
          .toLowerCase()
          .replace(/[.!?]+$/, "")
          .trim();
        if(/^\d+$/.test(raw)&&orderChanged())return changedNotice;
        const matches = workers.filter((w) => w.name.toLowerCase() === raw);
        return choose(
          /^\d+$/.test(raw)
            ? workers[Number(raw) - 1]
            : matches.length === 1
              ? matches[0]
              : undefined,
        );
      },
    },
    {
      phrases: ["read paused workers"],
      run: () =>
        !rows
          ? summary
          : all
              .filter((w) => w.paused)
              .map((w) => w.name)
              .join(". ") || "No paused workers.",
    },
    {
      phrases: ["read worker alerts"],
      run: () =>
        !rows
          ? summary
          : all
              .filter((w) => w.paused || needsAttention(w))
              .map((w) => w.name + ". " + status(w))
              .join(". ") || "No worker alerts.",
    },
    ...(item
      ? [
          {phrases:["why can't i pause it","why can i not pause it","why is this read only"],run:()=>{
             if(failed||item.contactLost)return "Contact lost. Refresh workers.";
             if(item.mode==="listener")return "Protected service. Pausing it could lose updates.";
             if(item.mode==="process"&&!item.running)return "This process ended. Only its history is available.";
             if(!canControl)return "Maintenance and operation permissions are required.";
             if(item.decisionProtocol!==1)return "This engine does not support reviewed changes.";
             if(item.transition||item.events[0]?.kind==="stopping")return "The previous change is unresolved. Check worker recovery.";
             if(item.paused)return "Already paused.";
             return allowedActions.includes("pause")?"Pause is available. Say pause it to review.":"The owner does not offer pause for this process.";
          }},
          ...(item.mode==="process"?[{phrases:["read plugin progress","read plugin children","read plugin scope"],run:()=>describe(item)}]:[]),
          { phrases: ["read worker details","what is it doing","read focused worker"], run: () => machine+". "+describe(item) },
          ...(["pause","resume"] as const).filter(verb=>!allowedActions.includes(verb)).map(verb=>({
            phrases:[verb+" it"],run:()=>machine+". "+item.name+". "+verb+" unavailable. "+status(item)+". Say read worker controls."
          })) ,
          {
            phrases: ["read worker history", "show worker history"],
            run: () => {
              showHistory(true);
              return historyText(item);
            },
          },
          {
            phrases: ["hide worker history"],
            run: () => {
              setReview(null);
              showHistory(false);
              return "History closed.";
            },
          },
          { phrases: ["follow worker"], run: () => follow(item) },
        ]
      : []),
    ...(followed
      ? [
          { phrases: ["stop following worker"], run: () => follow(null) },
          { phrases: ["open followed worker"], run: () => choose(followed) },
        ]
      : []),
    ...(current > 0 ? [{ phrases: ["previous worker page"], run: () => go(current - 1) }] : []),
    ...(current + 1 < pages ? [{ phrases: ["next worker page"], run: () => go(current + 1) }] : []),
  ]);
  return (
    <Card className="flex flex-col gap-2">
      {environmentId&&rows&&!failed&&<WorkerHandoff machine={environmentId} item={item} rows={all} choose={choose}/>}
      <WorkerRecovery rows={rows} machine={machine} failed={failed} refresh={refresh} choose={choose}/>
      {environmentId&&<div id="processes" className="scroll-mt-3">
        <Button variant="ghost" size="xs" aria-expanded={finder} onClick={()=>{if(!finder)go(0);setFinder(!finder)}}>{finder?"Close process finder":"Find a process"}</Button>
        {finder&&<ProcessFinder environmentId={environmentId} machine={machine} availability={failed?"Workers unavailable":rows?"":"Workers loading"}
          workers={failed?[]:all.map(w=>({key:"worker:"+w.id,title:w.name,kind:processKind(w),
            searchTerms:pluginWorker(w)?"Plugin "+w.mode:w.mode,
            revision:String(w.revision),state:status(w),detail:detail(w),limited:!!visibility(w),
            actions:permitted(w),review:(verb)=>reviewFromFinder(w,verb),
            controls:permitted(w).length ? "Say "+permitted(w).map(a=>a+" it").join(" or ")+" to review." : "Read only. No changes available for this worker.",
            priority:needsAttention(w)?4:w.paused?5:w.running&&w.mode!=="listener"?2:7,
            open:()=>{setFinder(false);return choose(w)+". Say read worker controls."}}))}/>}
      </div>}
      {group === "plugins" && (
        <p className="text-xs text-muted-foreground">
          Remote jobs show the actions their provider supports. Pausing a monitor only pauses updates.
          Local process controls can affect attached children.
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {issues.length > 0 && group !== "attention" && (
          <div className="w-full rounded-md border border-(--orbit-warn) p-3 text-sm">
            <button className="font-medium underline" onClick={() => filter("attention")}>
              Review {issues.length} paused or unhealthy workers
            </button>
            {issues.slice(0, 3).map((w) => (
              <button
                key={w.id}
                className="block w-full truncate py-1 text-left text-xs hover:underline"
                onClick={() => choose(w)}
              >
                {w.name} · {status(w)}
              </button>
            ))}
          </div>
        )}
        {slots && (members.length ? (
          <details className="w-full text-xs tabular-nums">
            <summary className="cursor-pointer py-1">{capacity}</summary>
            <ul className="text-muted-foreground grid gap-1 py-2">
              {memberStatus.map(label=><li key={label}>{label}</li>)}
            </ul>
          </details>
        ) : <div className="text-muted-foreground text-xs tabular-nums">{capacity}</div>)}
        {gate && <Button size="xs" variant="outline" onClick={() => choose(gate)}>Shared scheduling</Button>}
        <div role="group" aria-label="Filter workers" className="flex flex-wrap gap-1">
          {(["all", "providers", "attention", "periodic", "listener", "plugins", "paused"] as const).map(
            (value) => (
              <Button
                key={value}
                size="xs"
                variant={value === group ? "default" : "outline"}
                data-speech-action="local"
                aria-pressed={group === value}
                onClick={() => filter(value)}
              >
                {value === "providers" ? "Providers" : value === "attention"
                  ? "Needs attention"
                  : value === "periodic"
                    ? "Periodic"
                    : value === "listener"
                      ? "Listeners"
                      : value === "plugins"
                        ? "Plugin operations"
                        : value === "paused"
                          ? "Paused"
                          : "All workers"}
              </Button>
            ),
          )}
        </div>
        <span className="text-sm">{summary}</span>
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void refresh()}>
          Refresh workers
        </Button>
      </div>
      {followed && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button type="button" className="text-left underline" onClick={() => choose(followed)}>
            Following {followed.name} · {status(followed)}
          </button>
          <span className="text-xs text-muted-foreground">Activity open · Narration {level}</span>
          <button className="ml-auto text-xs underline" type="button" onClick={() => follow(null)}>
            Stop following
          </button>
        </div>
      )}
      <ol data-orbit-workers start={start + 1} className="divide-y">
        {visible.map((w, i) => (
          <li key={w.id} data-worker-id={w.id} data-worker-mode={w.mode}>
            <button
              type="button"
              data-speech-action="local"
              aria-pressed={w.id === selected}
              onClick={() => choose(w)}
              className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted/50 aria-pressed:bg-muted"
            >
              <span className="tabular-nums">{start + i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium first-letter:uppercase">{w.name}</span>
                <span className="block text-xs text-muted-foreground">{detail(w)}</span>
                {w.running&&!w.contactLost&&!w.progressStale&&w.progress&&w.progress.value<=100&&<progress aria-label={w.name+" reported progress"} className="mt-1 block h-1 w-full" value={w.progress.value} max={100}/>}
              </span>
              <StatusDot
                label={status(w)}
                tone={
                  w.paused
                    ? "warn"
                    : w.running
                      ? "live"
                      : w.outcome === "failed"
                        ? "danger"
                        : "idle"
                }
              />
            </button>
          </li>
        ))}
      </ol>
      {item && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <p className="flex-1 basis-52 text-sm">
            {item.mode === "listener"
              ? "Protected service. Stopping it could lose updates."
              : item.contactLost ? "Host contact lost. Controls will return after reconnection."
              : item.id.startsWith("previous-plugin-")?"Previous session · History only."
              : item.decisionProtocol !== 1 ? "Read only. Update the engine to control this worker."
              : !canControl
                ? "Read only. Maintenance and operation permissions required."
                : preview}
          </p>
          <div className="basis-full text-xs text-muted-foreground">
            {machine} · {item.name} · {status(item)}
            {item.events[0] && " · Last event "+time(item.events[0].at)}
            {allowedActions.length>0 && " · "+allowedActions.map(a=>a+" "+(item.remoteActions?"remote job":processItem?"plugin process":"worker")).join(" / ")}
          </div>
          <Button
            size="xs"
            variant="outline"
            aria-expanded={history}
            onClick={() => showHistory(!history)}
          >
            History
          </Button>
          {watching !== item.id && (
            <Button size="xs" variant="outline" onClick={() => follow(item)}>
              Follow worker
            </Button>
          )}
          {suspendable && review !== stopKey && (
            <Button size="orbit" variant="outline" onClick={async () => {if(await prepare(signal)) setReview("signal:" + stopKey)}}>
              {signalLabel} {item?.providerRole === "starts" ? "new turns" : item?.remoteActions ? "remote job" : "plugin process"}
            </Button>
          )}
          {suspendable && review === "signal:" + stopKey ? (
            <>
              <span role="status" className="basis-full text-sm">
                {signalPreview}
              </span>
              <Button size="orbit" onClick={() => void change(signal)}>
                Confirm {signal}
              </Button>
              <Button size="orbit" variant="outline" onClick={() => setReview(null)}>
                Cancel
              </Button>
            </>
          ) : actionable && stopKey && review !== stopKey ? (
            <Button size="orbit" variant="outline" onClick={async () => {if(await prepare(action)) setReview(stopKey)}}>
              {item.providerRole === "turn" ? "Stop turn" : item.remoteActions ? "Stop remote job" : processItem ? "Stop plugin process" : item.paused ? "Resume worker" : "Pause worker"}
            </Button>
          ) : (
            actionable && (
              <>
                <Button size="orbit" variant="outline" onClick={() => void change()}>
                  {item.remoteActions ? "Confirm remote job stop" : processItem
                    ? "Confirm plugin process stop"
                    : item.paused
                      ? "Confirm resume"
                      : "Confirm pause"}
                </Button>
                {(
                  <Button size="orbit" variant="outline" onClick={() => setReview(null)}>
                    Cancel
                  </Button>
                )}
              </>
            )
          )}
        </div>
      )}
      {item && history && (
        <ol className="border-l pl-3 text-sm" aria-label="Worker history">
          {item.events.map((event, index) => (
            <li key={index} className="flex justify-between gap-3 py-1">
              <span className="first-letter:uppercase">{event.kind}</span>
              <time className="text-muted-foreground" dateTime={new Date(event.at).toISOString()}>
                {time(event.at)}
              </time>
            </li>
          ))}
        </ol>
      )}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {failed ? "" : busy ? "Updating worker…" : receipt}
      </p>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-xs">
          <span className="mr-auto text-muted-foreground">Say “Select worker” and its number.</span>
          <Button size="xs" variant="outline" disabled={!current} onClick={() => go(current - 1)}>
            Previous
          </Button>
          {current + 1} / {pages}
          <Button
            size="xs"
            variant="outline"
            disabled={current + 1 === pages}
            onClick={() => go(current + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </Card>
  );
}
