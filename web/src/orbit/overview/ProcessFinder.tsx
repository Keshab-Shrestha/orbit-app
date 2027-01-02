import type { OrchestrationV2PendingBackgroundTask } from "@orbit/contracts";
import {readHelperHealth,subscribeHelperHealth} from "../computer/helperSnapshot";
import {useVoiceRuntime,useBridgeSnapshot,getVoiceRuntime} from "../voice/voiceRuntime";
import { processTree } from "./processTree";
import {useOperations,stopOperation} from "../setup/operations";
import {macDesktop} from "../../lib/macDefaults";
import { SelectionHandoff } from "./SharedActivity";
import { useActivity } from "./activity";
import { useStatusLabel } from "../voice/visibleStatus";
import { ProcessChanges } from "./ProcessChanges";
import { useSyncExternalStore } from "react";
import { readRequests, subscribeRequests, describeRequests } from "../api/requestActivity";
import { useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { threadKey } from "@orbit/client-runtime/state/entities";
import type { EnvironmentId } from "@orbit/contracts";
import { useHiddenThreadKeys, useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { resolveSidebarThreadStatus } from "../../components/Sidebar.logic";
import { useOrbitQuery, type OrbitApi } from "../api";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { Button } from "../../components/ui/button";

const taskKind = (task: OrchestrationV2PendingBackgroundTask) =>
  ({ command: "Command", monitor: "Monitor", subagent: "Agent", background_task: "Background task" })[task.kind];

export type ProcessEntry = {
  limited?:boolean;
  searchTerms?: string;
  key: string;
  parentKey?: string | undefined;
  title: string;
  kind: string;
  state: string;
  detail: string;
  priority: number;
  revision?: string | number;
  controls?: string;
  actions?: readonly ("pause" | "resume" | "stop")[];
  review?: (verb: "pause" | "resume" | "stop") => string | Promise<string>;
  open: () => string | Promise<string>;
};
function controlLabel(row: ProcessEntry) {
  if (!row.review || !row.actions?.length) return "Inspect only";
  return (row.limited ? "Limited · " : "") + row.actions.join(" / ");
}

type Props = {
  environmentId: EnvironmentId;
  machine: string;
  workers: ProcessEntry[];
  availability: string;
};
const loadTasks = (api: OrbitApi) => api.tasks.list();
async function loadFlows(api: OrbitApi) {
  const flows = await api.workflows.list();
  const attempts = await Promise.all(
    flows
      .filter((flow) => flow.execution)
      .map(async (flow) => {
        try {
          return {
            flow,
            runs: (await api.workflows.history(flow.id)).filter((r) => r.result === "active"),
          };
        } catch {
          return { flow, runs: null };
        }
      }),
  );
  return { flows, attempts };
}
const loadSchedules = (api: OrbitApi) => api.routines.list();

const noVoice = () => () => {};
function PrimaryFinder(props: Props) {
  const branch = useActivity()?.section;
  const tasks = useOrbitQuery(["tasks"], loadTasks);
  const flows = useOrbitQuery(["workflows"], loadFlows);
  const schedules = useOrbitQuery(["routines"], loadSchedules);
  const navigate = useNavigate();
  const agents = useOrbitQuery(["agents"], loadAgents);
  const extra: ProcessEntry[] = [];
  const screen = useSyncExternalStore(subscribeHelperHealth,readHelperHealth,readHelperHealth);
  const bridge = useBridgeSnapshot();
  const runtime = useVoiceRuntime();
  // Exclude microphone levels and captions. A new capture changes the stop target.
  const controller = runtime?.controller;
  const phase = useSyncExternalStore(controller?.subscribe ?? noVoice,
    () => controller?.getSnapshot().phase ?? "unavailable", () => "unavailable");
  const started = useSyncExternalStore(controller?.subscribe ?? noVoice,
    () => controller?.getSnapshot().startedAt ?? 0, () => 0);
  if (macDesktop) {
    const voiceSettings = () => {void navigate({to:"/settings/voice"}); return "Voice settings.";};
    const active = screen==="Active" || screen==="Review on Mac";
    extra.push({
      key:"mac:screen",kind:"Mac helper",title:"Computer control",state:screen,
      detail:"Screen helper · "+(active ? "Say read computer steps." : "Computer settings"),
      controls:active?"Say halt computer control. Approvals stay on the Mac.":"Inspect only. No active session reported.",
      priority:active?0:7,
      open:()=>{void navigate({to:"/settings/maintenance"});return "Privacy and computer controls.";},
    },{
      key:"mac:keys",kind:"Mac helper",title:"Voice shortcuts",state:runtime ? bridge.link : "Unreported",
      detail:bridge.native && bridge.connected && bridge.permissions ?
        "Input monitoring "+(bridge.permissions.inputMonitoring?"allowed":"off")+" · Accessibility "+(bridge.permissions.accessibility?"allowed":"off") :
        "Shortcut permissions unconfirmed",
      controls:"Open Voice settings to change shortcuts.",priority:7,open:voiceSettings,
    });
    const stoppable = phase==="listening" || phase==="speaking" || phase==="transcribing";
    extra.push({
      key:"mac:voice",kind:"Voice",title:"Voice session",state:phase,revision:started,
      detail:"Mac voice input and playback",priority:stoppable?1:7,open:voiceSettings,
      controls:stoppable?"Stop voice input or playback only. Submitted work continues.":"Open Voice settings.",
      ...(stoppable?{actions:["stop"] as const,review:()=>{
        const live = getVoiceRuntime()?.controller;
        const snapshot = live?.getSnapshot();
        if (!live || live!==controller || snapshot?.startedAt!==started || snapshot.phase!==phase)
          return "Voice session changed. Read processes again.";
        live.abort();
        return "Voice stopped. Submitted work continues.";
      }}:{}),
    });
  }
  const operations=useOperations();
  if(macDesktop)for(const job of operations){
    extra.push({key:"operation:"+job.id,title:job.title,kind:job.owner,state:job.state,
     revision:job.updated,priority:job.state==="Running"?1:job.state==="Failed"?2:5,
     detail:[job.boundary,job.detail,new Date(job.updated).toLocaleTimeString()].join(" · "),
     controls:job.stop?"Stop available. Pause is unavailable.":"Inspect in "+job.owner+".",
     ...(job.stop?{actions:["stop"] as const,review:()=>stopOperation(job.id)}:{}),
     open:()=>{
       if (job.owner === "Skills") {
         void navigate({to:"/orbit/library",search:{tab:"skills",skillView:"shared"}});
         return "Shared skills.";
       }
       void navigate({to:job.owner==="Memory"?"/orbit/memory":job.owner==="Voice"?"/settings/voice":job.owner==="Decisions"?"/settings/providers":"/settings/about"});return "Opening "+job.owner;}
    });
  }
  const requests = useSyncExternalStore(subscribeRequests, readRequests, readRequests);
  for (const r of requests
    .filter((r) => macDesktop || r.state === "Waiting" || r.state === "Uncertain" || r.state === "Refused")
    .slice(0, macDesktop ? undefined : 20)) {
    extra.push({
      key: "service:" + r.id,
      kind: "Service request",
      title: r.title,
      state: r.state,
      priority: r.state === "Waiting" ? 3 : 6,
      detail: "This window · " + new Date(r.at).toLocaleTimeString()+(r.duration===undefined?"":" · "+r.duration+" ms"),
      controls: "Read only. Check owner status before retrying.",
      open: () => {
        const target = document.querySelector<HTMLDetailsElement>("[data-service-history]");
        if (target) {
          target.open = true;
          target.scrollIntoView({ block: "nearest" });
        }
        return describeRequests();
      },
    });
  }
  const taskMap = new Map((tasks.data ?? []).map((t) => [t.id, t]));
  const agentMap = new Map((agents.data ?? []).map((a) => [a.id, a.name]));
  for (const { flow, runs } of flows.data?.attempts ?? []) {
    for (const run of runs ?? []) {
      for (const [index, step] of (run.stepProgress ?? []).entries()) {
        const task = step.taskId ? taskMap.get(step.taskId) : undefined;
        const cancelled = run.cancelledSteps?.includes(index + 1);
        const state = cancelled
          ? "Cancelled"
          : (task?.state ??
            (step.taskId ? "Status unavailable" : run.paused ? "Scheduling paused" : "Pending"));
        const deps = step.dependencies.map((n) => {
          const id = run.stepProgress?.[n - 1]?.taskId;
          return n + " " + (id ? (taskMap.get(id)?.state ?? "unknown") : "pending");
        });
        extra.push({
          key: JSON.stringify(["step", flow.id, run.id, index]),
          kind: "Workflow step",
          title: flow.name + " · Step " + (index + 1),
          state,
          parentKey: step.taskId ? "task:" + step.taskId : macDesktop ? "Workflow:" + flow.id : undefined,
          revision: run.revision ?? run.startedAt,
          detail: [
            agentMap.get(step.agentId) ?? "Agent",
            new Date(run.startedAt).toLocaleString(),
            deps.length ? "Depends on " + deps.join(", ") : "Independent",
          ].join(" · "),
          priority:
            state === "needs-you"
              ? 0
              : state === "running"
                ? 2
                : state === "failed"
                  ? 4
                  : cancelled || state === "done"
                    ? 8
                    : 5,
          controls:
            "Open Automations to review scheduling or pending steps. Running tasks have separate controls.",
          open: async () => {
            await navigate({
              to: "/orbit/automations",
              search: { tab: "workflows", automation: flow.id },
            });
            return "Automations. " + flow.name;
          },
        });
      }
    }
  }
  const recentDone = new Set(
    (tasks.data ?? [])
      .filter((t) => t.state === "done")
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 20)
      .map((t) => t.id),
  );
  for (const t of tasks.data ?? []) {
    if (
      !macDesktop && t.state === "done" &&
      !recentDone.has(t.id) &&
      branch !== "task:" + t.id &&
      branch !== "task:" + t.parentId
    )
      continue;
    const owner = t.agentId ? agentMap.get(t.agentId) : undefined;
    const parent = t.parentId ? taskMap.get(t.parentId) : undefined;
    extra.push({
      key: "task:" + t.id,
      parentKey: t.parentId ? "task:" + t.parentId : undefined,
      title: t.title,
      revision: t.updatedAt,
      kind: "Task",
      state: t.state,
      detail: [
        owner ?? (t.agentId ? "Assigned" : "Unassigned"),
        parent && "From " + parent.title,
        new Date(t.updatedAt).toLocaleString(),
      ]
        .filter(Boolean)
        .join(" · "),
      priority:
        t.state === "needs-you"
          ? 0
          : t.state === "running"
            ? 2
            : t.state === "failed"
              ? 4
              : t.state === "done"
                ? 8
                : 5,
      open: async () => {
        await navigate({ to: "/orbit/work", search: { tab: "board" }, hash: t.id });
        return "Task board. " + t.title;
      },
    });
  }
  for (const [kind, items] of [
    ["Workflow", flows.data?.flows],
    ["Routine", schedules.data],
  ] as const) {
    for (const entry of items ?? []) {
      const run = "execution" in entry ? entry.execution : undefined;
      const enabled = "paused" in entry ? !entry.paused : entry.enabled;
      extra.push({
        key: kind + ":" + entry.id,
        title: entry.name,
        revision: JSON.stringify(entry),
        kind,
        state: run ? (run.paused ? "Run paused" : "Run active") : enabled ? "Enabled" : "Disabled",
        detail: run
          ? run.pending + " pending · Trigger " + (enabled ? "on" : "off")
          : "schedule" in entry
            ? [
                entry.schedule,
                entry.lastResult && "Last run " + entry.lastResult,
                entry.nextRunAt && "Next " + new Date(entry.nextRunAt).toLocaleString(),
              ]
                .filter(Boolean)
                .join(" · ")
            : "Open automation for trigger and run history",
        priority: run ? (run.paused ? 5 : 2) : 6,
        open: async () => {
          await navigate({
            to: "/orbit/automations",
            search: { tab: "workflows", automation: entry.id },
          });
          return "Automations. " + entry.name;
        },
      });
    }
  }
  const availability = [
    props.availability,
    flows.data?.attempts.some((item) => !item.runs) ? "Some workflow steps unavailable" : "",
    ...[tasks, flows, schedules, agents].map((source, i) =>
      source.status === "ready"
        ? ""
        : ["Tasks", "Workflows", "Routines", "Agents"][i] +
          " " +
          (source.status === "loading" ? "loading" : "unavailable"),
    ),
  ]
    .filter(Boolean)
    .join(". ");
  return <Results {...props} availability={availability} extra={extra} />;
}
const loadAgents = (api: OrbitApi) => api.agents.list();

// The microphone and read-aloud operations are themselves produced by speech.
// They must never move a numbered target or invalidate the command in flight.
function VoiceProcesses({ session, jobs }: { session: ProcessEntry; jobs: ProcessEntry[] }) {
  const panel = useRef<HTMLDetailsElement>(null);
  const summary = "Voice session · " + session.state;
  const stop = session.actions?.includes("stop") ? session.review : undefined;
  useVoiceActions([
    {
      phrases: ["read voice operations", "show voice operations"],
      run: () => {
        if (panel.current) {
          panel.current.open = true;
          panel.current.scrollIntoView({block:"nearest"});
        }
        return [summary, ...jobs.slice(0, 5).map(job => job.title + " · " + job.state)].join(". ");
      },
    },
    {phrases:["close voice operations"], run:() => {
      if (panel.current) panel.current.open = false;
      return "Voice operations closed.";
    }},
    {phrases:["stop voice session"], run:() => stop ? stop("stop") : "No active voice input or playback."},
    {phrases:["open voice controls"], run:session.open},
  ]);
  return (
    <details ref={panel} className="rounded-lg border px-3 text-xs">
      <summary className="cursor-pointer py-2">{summary}</summary>
      <p className="text-muted-foreground">{session.controls}</p>
      <div className="flex gap-2 py-2">
        {stop && <Button size="xs" variant="outline" onClick={() => void stop("stop")}>Stop voice session</Button>}
        <Button size="xs" variant="ghost" onClick={() => void session.open()}>Open voice controls</Button>
      </div>
      <ol className="max-h-40 overflow-auto" aria-label="Voice operations">
        {jobs.map(job => <li key={job.key} className="pb-2">
          <p>{job.title} · {job.state}</p>
          <p className="text-muted-foreground">{job.detail}</p>
        </li>)}
      </ol>
    </details>
  );
}

function Results({
  environmentId,
  machine,
  workers,
  extra,
  availability,
}: Props & { extra: ProcessEntry[] }) {
  const navigate = useNavigate();
  const hidden = useHiddenThreadKeys();
  const threads = useThreadShells();
  const section = useActivity()?.section;
  const [branch, setBranch] = useState(section?.startsWith("task:") ? section : null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [focus, setFocus] = useState<{ scope: string; key: string } | null>(null);
  const all = [...extra, ...workers];
  const voice = macDesktop ? all.find(row => row.key === "mac:voice") : undefined;
  const audio = voice ? all.filter(row => row.kind === "Voice" && row !== voice) : [];
  const entries = voice ? all.filter(row => row.kind !== "Voice") : all;
  for (const t of threads) {
    if (
      t.environmentId !== environmentId ||
      t.archivedAt ||
      t.deletedAt ||
      hidden.has(threadKey({ environmentId, threadId: t.id }))
    )
      continue;
    const state = resolveSidebarThreadStatus(t);
    const detail = "Chat updated " + new Date(t.updatedAt).toLocaleString();
    const open = async () => {
      await navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: t.id },
      });
      return "Chat. " + t.title;
    };
    if (state !== "ready" || (macDesktop && t.pendingBackgroundTasks?.length))
      entries.push({
        key: "chat:" + t.id,
        title: t.title,
        revision: t.updatedAt,
        kind: "Chat",
        state,
        detail,
        open,
        priority:
          state === "approval"
            ? 0
            : state === "input" || state === "request"
              ? 1
              : state === "working"
                ? 2
                : state === "preparing"
                  ? 3
                  : state === "waiting"
                    ? 5
                    : 4,
      });
    for (const task of t.pendingBackgroundTasks ?? [])
      entries.push({
        key: JSON.stringify([t.id, task.sourceThreadId, task.taskId]),
        ...(macDesktop ? { parentKey: "chat:" + t.id } : {}),
        kind: taskKind(task),
        revision: t.updatedAt,
        title: t.title,
        state: task.awaited ? "Waiting" : "Running",
        priority: task.awaited ? 5 : 2,
        detail,
        open,
      });
  }
  const inventory = new Map<string, { count: number; control: number; limited:number }>();
  for (const row of entries) {
    const group = inventory.get(row.kind) ?? { count: 0, control: 0, limited:0 };
    group.count++;
    if (row.review && row.actions?.length) {
      if (macDesktop && row.limited) group.limited++;
      else group.control++;
    }
    inventory.set(row.kind, group);
  }
  const partial = entries.filter(r=>r.limited&&r.review&&r.actions?.length).length;
  const direct = entries.filter(r=>r.review&&r.actions?.length).length;
  const coverageText = [direct-partial+" direct",partial+" limited controls",entries.length-direct+" inspect here",
    "Unreported plugin children cannot be counted"].join(" · ");
  const coverage = useRef<HTMLDetailsElement>(null);
  const groups = Array.from(inventory);
  const words = query.toLowerCase().trim().split(/\s+/);
  const [category, setCategory] = useState("");
  const [access, setAccess] = useState("All");
  const accessFilters = ["All", "Direct", "Limited", "Inspect only"];
  function selectAccess(value: string) {
    setAccess(value);
    setFocus(null);
    setPage(0);
    announced.current = null;
    return value + " processes. Say read processes.";
  }
  const tree = macDesktop && branch ? processTree(entries, branch) : null;
  const results = (tree?.rows ?? entries)
    .filter(r => !category || r.kind === category)
    .filter(r => access === "All" || access === (
      r.review && r.actions?.length ? (r.limited ? "Limited" : "Direct") : "Inspect only"
    ))
    .filter((r) => tree || !branch || r.key === branch || r.parentKey === branch)
    .filter((r) =>
      words.every((word) =>
        [r.title, r.kind, r.state, r.detail, r.searchTerms].join(" ").toLowerCase().includes(word),
      ),
    )
    .sort((a, b) => tree ? 0 : Number(b.key === branch) - Number(a.key === branch) || a.priority - b.priority);
  const last = Math.max(0, Math.ceil(results.length / 6) - 1);
  const current = Math.min(last, page);
  const visible = results.slice(current * 6, current * 6 + 6);
  const scope = JSON.stringify([environmentId, query, current, category, access]);
  const announced = useRef<string | null>(null);
  const order = JSON.stringify([scope, access, visible.map((r) => macDesktop ? [r.key,r.revision,r.state,r.actions] : r.key)]);
  const numbered = (run: () => string | Promise<string>, requireRead = false) => () => {
    if (requireRead && announced.current === null)
      return "Say read processes before choosing a number.";
    if (announced.current !== null && announced.current !== order)
      return "The process order changed. Say read processes again before choosing a number.";
    return run();
  };
  const focused =
    focus?.scope === scope
      ? visible.find((r) => r.key === focus.key)
      : visible.find((r) => r.key === branch);
  const parent = macDesktop && focused?.parentKey ? entries.find(r => r.key === focused.parentKey) : undefined;
  const children = macDesktop && focused ? entries.filter(r => r.parentKey === focused.key) : [];
  function follow(row: ProcessEntry) {
    filter("");
    setBranch(row.key);
    setFocus({ scope: JSON.stringify([environmentId, "", 0, "", "All"]), key: row.key });
    return describe(row) + ". Say read processes for the reported branch.";
  }
  const focusStatus = useStatusLabel(focused ? focused.kind + " · " + focused.state : "");
  const describe = (r: ProcessEntry) =>
    [machine, r.title, r.kind, r.state, r.detail, r.controls].filter(Boolean).join(". ");
  function inspect(r: ProcessEntry) {
    setFocus({ scope, key: r.key });
    return describe(r).replace(/\.$/, "") + (r.actions?.length ? "." : ". Say open its controls.");
  }
  const summary = [
    machine,
    category,
    results.length + (results.length === 1 ? " match" : " matches"),
    availability,
  ]
    .filter(Boolean)
    .join(". ");
  function selectCategory(name: string) {
    filter("");
    setCategory(name);
    if (coverage.current) coverage.current.open = false;
    return name + " · " + (inventory.get(name)?.count ?? 0) + " reported. Say read processes.";
  }
  function filter(value: string) {
    setCategory("");
    setBranch(null);
    if (!value) setAccess("All");
    setFocus(null);
    announced.current = null;
    setQuery(value);
    setPage(0);
    return "Process filter " + (value || "cleared") + ". Say read processes.";
  }
  useVoiceTarget(
    JSON.stringify([
      environmentId,
      category,
      access,
      query,
      current,
      focused?.key,
      visible.map((r) => [r.key, r.state, r.revision]),
    ]),
  );
  useVoiceActions([
    ...(macDesktop ? groups.map(([name]) => ({
      phrases: ["show process group " + name.toLowerCase()],
      run: () => selectCategory(name),
    })) : []),
    ...(macDesktop ? [{
      phrases: ["close process coverage", "hide process coverage"],
      run: () => {
        if (coverage.current) coverage.current.open = false;
        return "Process coverage closed.";
      },
    }] : []),
    ...(macDesktop ? accessFilters.map(label => ({
      phrases: ["filter processes " + label.toLowerCase()],
      run: () => selectAccess(label),
    })) : []),
    {
      phrases: ["show process coverage", "read process coverage"],
      run: () => {
        if (coverage.current) {
          coverage.current.open = true;
          coverage.current.scrollIntoView({ block: "nearest" });
        }
        return [
          machine,
          availability,
          ...(voice ? ["Voice is separate. Say read voice operations."] : []),
          ...(macDesktop?[coverageText, "Say show process group followed by a category."]:[]),
          ...groups.map(
            ([name, g]) =>
              name + ". " + g.count + " reported. " + g.control + " with direct controls." + (g.limited ? " "+g.limited+" limited." : ""),
          ),
        ]
          .filter(Boolean)
          .join(" ");
      },
    },
    {
      phrases: ["find process"],
      prefix: "find process",
      run: (value) =>
        /^code(?: |$)/i.test(value)
          ? "Say use process code followed by eight digits."
          : filter(value),
    },
    { phrases: ["search processes"], prefix: "search processes", run: filter },
    { phrases: ["clear process search", "show all processes"], run: () => filter("") },
    {
      phrases: ["read processes", "read process list"],
      run: () => {
        announced.current = order;
        return [
          summary,
          ...visible.map((r, i) => [i + 1, r.kind, r.title, r.state,
            macDesktop ? controlLabel(r) : "",
          ].filter(Boolean).join(". ")),
        ].join(". ");
      },
    },
    ...(focused
      ? [
          ...(macDesktop ? [{
            phrases: ["read process controls", "what can i do with this process"],
            run: () => [focused.title, controlLabel(focused), focused.controls ?? "Say open its controls."].join(". "),
          }] : []),
          ...(parent ? [{phrases: ["show parent process"],run: () => follow(parent)}] : []),
          ...(children.length ? [{phrases: ["show child processes","show process tree"],run: () => follow(focused)}] : []),
          {
            phrases: ["what is it doing", "read focused process", "who owns it"],
            run: () => describe(focused),
          },
          ...(macDesktop&&focused.limited?[{phrases:["stop this child","pause this child","read child controls"],run:()=>focused.title+". Individual child control unavailable. Parent unchanged."}]:[]),
          ...(["pause", "resume", "stop"] as const).map((verb) => ({
            phrases: [verb + " it", verb + " focused process"],
            run: () =>
              focused.review && focused.actions?.includes(verb)
                ? focused.review(verb)
                : focused.title +
                  ". " +
                  verb +
                  " unavailable here. " +
                  (focused.controls ?? "Say open its controls to check the owning page."),
          })),
          { phrases: ["open its controls", "open focused process"], run: focused.open },
          {
            phrases: ["close process details"],
            run: () => {
              setFocus({ scope, key: "" });
              return "Details closed.";
            },
          },
        ]
      : []),
    ...visible.flatMap((r, i) => [
      ...(macDesktop ? (["pause","resume","stop"] as const).map(verb => ({
        phrases: [verb+" process "+(i+1)],
        run: numbered(() => {
          if (!r.review || !r.actions?.includes(verb))
            return r.title+". "+verb+" unavailable. "+(r.controls ?? "Say open process "+(i+1)+" for details.");
          return r.review(verb);
        }, true),
      })) : []),
      { phrases: ["inspect process " + (i + 1), "open process " + (i + 1)], run: numbered(r.open) },
      {
        phrases: [
          "read process " + (i + 1),
          "what is the " +
            ["first", "second", "third", "fourth", "fifth", "sixth"][i] +
            " one doing",
        ],
        run: numbered(() => inspect(r)),
      },
    ]),
    ...[-1, 1].flatMap((delta) =>
      current + delta < 0 || current + delta > last
        ? []
        : [
            {
              phrases: [delta > 0 ? "next process page" : "previous process page"],
              run: () => {
                setFocus(null);
                setPage(current + delta);
                return "Page " + (current + delta + 1) + ". Say read processes.";
              },
            },
          ],
    ),
  ]);
  return (
    <div className="space-y-2 border-b pb-3">
      {voice && <VoiceProcesses session={voice} jobs={audio} />}
      {category && <button type="button" className="text-xs underline" onClick={() => filter("")}>
        {category} · Show all processes
      </button>}
      {branch && (
        <button className="text-xs underline" onClick={() => filter("")}>
          {macDesktop ? "Process tree" : "Selected assignment"} · Show all processes
        </button>
      )}
      <input
        type="search"
        aria-label="Find process"
        placeholder="Name, owner, type or status"
        className="h-9 w-full rounded-lg border bg-background/50 px-3 text-sm"
        value={query}
        onChange={(e) => filter(e.target.value)}
      />
      <p role="status" className="text-xs text-muted-foreground">
        {summary}
      </p>
      {macDesktop && <div role="group" aria-label="Process controls" className="flex flex-wrap gap-1">
        {accessFilters.map(label => <Button size="xs" key={label} aria-pressed={access === label}
          variant={access === label ? "default" : "ghost"} onClick={() => selectAccess(label)}>
          {label}
        </Button>)}
      </div>}
      <details ref={coverage} className="text-xs border-b pb-2">
        <summary className="cursor-pointer">Process coverage · {entries.length} reported</summary>
        {macDesktop&&<p className="my-2">{coverageText}</p>}
        <p className="my-2 text-muted-foreground">
          Before filtering · Direct controls require owner support. Open details for other actions.
        </p>
        {groups.map(([name, g]) => (
          <button
            key={name}
            className="flex w-full justify-between rounded-md px-2 py-2 hover:bg-muted"
            title={macDesktop ? "Show process group " + name.toLowerCase() : undefined}
            onClick={() => {
              if (macDesktop) return void selectCategory(name);
              filter(name);
              if (coverage.current) coverage.current.open = false;
            }}
          >
            <span>{name}</span>
            <span>
              {g.count} reported · {g.control} direct{g.limited ? " · "+g.limited+" limited" : ""}
            </span>
          </button>
        ))}
      </details>
      <SelectionHandoff
        kind="process"
        machine={environmentId}
        rows={entries.filter((r) => !r.key.startsWith("service:"))}
        item={focused?.key.startsWith("service:") ? undefined : focused}
        identity={(r) => [r.key, r.revision, r.state]}
        choose={(r) => {
          filter("");
          setBranch(r.key);
          setFocus({ scope: JSON.stringify([environmentId, "", 0, "", "All"]), key: r.key });
          return describe(r);
        }}
      />
      <ol className="divide-y">
        {visible.map((r, i) => (
          <li key={r.key} className="flex items-center gap-1"
            style={tree ? {paddingLeft: Math.min(tree.depth.get(r.key) ?? 0, 5) * 10} : undefined}>
            {!!tree?.depth.get(r.key) && <span className="text-muted-foreground" aria-hidden>└</span>}
            <button
              type="button"
              onClick={() => void r.open()}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
            >
              <span className="tabular-nums text-muted-foreground">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{r.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {r.kind} · {macDesktop && controlLabel(r) + " · "}{r.detail}
                </span>
              </span>
              <span className="max-w-[36%] text-xs">{r.state}</span>
            </button>
            <Button
              size="xs"
              variant="ghost"
              aria-label={"Details for " + r.title}
              aria-pressed={focused === r}
              onClick={() => inspect(r)}
            >
              Details
            </Button>
          </li>
        ))}
      </ol>
      {focused && (
        <section
          ref={focusStatus}
          aria-label="Focused process"
          className="space-y-2 rounded-lg bg-muted/60 p-3 text-xs"
        >
          <p className="font-medium">
            {focused.title} · {focused.state}
          </p>
          <p className="break-words text-muted-foreground">
            {machine} · {focused.detail}
          </p>
          {focused.controls && <p>{focused.controls}</p>}
          {(parent || children.length > 0) && <div className="flex flex-wrap gap-2">
            {parent && <Button variant="outline" size="xs" onClick={() => follow(parent)}>Parent · {parent.title.slice(0,28)}</Button>}
            {children.length > 0 && <Button variant="outline" size="xs" onClick={() => follow(focused)}>Show child processes · {children.length}</Button>}
          </div>}
          <div className="flex gap-2">
            {macDesktop && focused.review && focused.actions?.map(verb =>
              <Button key={verb} size="xs" onClick={() => void focused.review?.(verb)}>
                {verb[0]?.toUpperCase()}{verb.slice(1)}
              </Button>)}
            <Button size="xs" onClick={() => void focused.open()}>
              Open details
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setFocus({ scope, key: "" })}>
              Close
            </Button>
          </div>
        </section>
      )}
      <ProcessChanges scope={macDesktop?environmentId:undefined} key={environmentId} entries={voice ? [...entries, voice, ...audio] : entries} machine={machine} />
      {last > 0 && (
        <div className="flex items-center justify-between text-xs">
          <Button
            size="xs"
            variant="ghost"
            disabled={!current}
            onClick={() => {
              setFocus(null);
              setPage(current - 1);
            }}
          >
            Previous
          </Button>
          {current + 1} / {last + 1}
          <Button
            size="xs"
            variant="ghost"
            disabled={current === last}
            onClick={() => {
              setFocus(null);
              setPage(current + 1);
            }}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

export function ProcessFinder(props: Props) {
  const primary = usePrimaryEnvironmentId();
  return primary === props.environmentId ? (
    <PrimaryFinder key={props.environmentId} {...props} />
  ) : (
    <Results
      key={props.environmentId}
      {...props}
      extra={[]}
      availability={[props.availability, "Chat and worker activity only"]
        .filter(Boolean)
        .join(". ")}
    />
  );
}
