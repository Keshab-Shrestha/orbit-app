import { runUiTask } from "~/lib/runUiTask";
import { useMemo, useState, useEffect } from "react";
import { Network, GripVertical } from "lucide-react";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { usePrimaryEnvironmentId, useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useOrbitApi, type Agent, type Skill, type Task } from "../api";
import { CanvasSurface } from "../automations/CanvasSurface";
import { boundsOf } from "../automations/geometry";
import { useCanvasSize, useSizedViewport } from "../automations/useViewport";
import {
  ORG_NODE_H as H,
  ORG_NODE_W as W,
  ORG_YOU_ID,
  fitOrg,
  layoutOrg,
  orgEdgePath,
} from "./orgLayout";
import { descendantsOf } from "./orgDrop";
import { TeamInsights } from "./TeamInsights";
import { useGoals } from "./useGoals";
import { useTaskRunViews } from "./useTaskRunViews";
import type { AgentLoad } from "./agentLoad";

type Props = {
  agents: readonly Agent[];
  skills: readonly Skill[];
  tasks: readonly Task[];
  loads: ReadonlyMap<string, AgentLoad>;
  open: (id: string) => void;
  create: () => void;
};
const dragType = "application/x-orbit-queued-task";
const available = (a: Agent, loads: Props["loads"]) =>
  a.status === "idle" && loads.get(a.id)?.state === "available";
const free = (t: Task) =>
  !t.agentId &&
  !t.parentId &&
  !t.planId &&
  t.state === "queued" &&
  !t.labels.some((l) => l === "from-chat" || l.startsWith("wf:"));
export function LiveTeam({ agents, tasks, skills, loads, open, create }: Props) {
  const api = useOrbitApi();
  const environment = usePrimaryEnvironmentId();
  const connected = useEnvironments().environments.some(
    (e) => e.environmentId === environment && e.connection.phase === "connected",
  );
  const operate = useEnvironmentScope(environment, AuthOrchestrationOperateScope) && connected;
  const { goals } = useGoals();
  const runs = useTaskRunViews();
  const [focus, setFocus] = useState("");
  const [choice, pick] = useState("");
  const [target, aim] = useState("");
  const [busy, lock] = useState(false);
  const [message, notify] = useState("");
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 3000);
    return () => clearInterval(timer);
  }, []);
  const team = useMemo(() => {
    if (!focus || !agents.some((a) => a.id === focus)) return agents;
    const children = descendantsOf(agents, focus);
    return agents.filter((a) => a.id === focus || children.has(a.id));
  }, [agents, focus]);
  const canvas = useCanvasSize();
  const layout = useMemo(() => layoutOrg(team, canvas.size), [team, canvas.size]);
  const { positions, you, edges, bands } = layout;
  const viewport = useSizedViewport(
    canvas,
    JSON.stringify([team.map((a) => [a.id, a.tier, a.reportsTo, a.department]), canvas.size]),
    boundsOf([{ ...you, width: W, height: H }, ...bands]),
    fitOrg,
  );
  const managed = new Set(
    goals.flatMap((g) => [g.goalTaskId, ...g.portions.map((p) => p.startedTaskId)]),
  );
  const queue = tasks.filter((t) => free(t) && !managed.has(t.id) && !runs.byTask.has(t.id));
  const task = queue.find((t) => t.id === choice);
  const recipient = task && team.find((a) => a.id === target && available(a, loads));
  const ready = operate && runs.ready && !busy;
  const assign = async () => {
    if (!task || !recipient || !ready) return;
    lock(true);
    notify("");
    await runUiTask(async () => {
      const current = await api.agents.get(recipient.id);
      if (!current || current.status !== "idle")
        throw new Error("This agent is no longer available.");
      await api.tasks.update(task.id, { agentId: recipient.id, claimQueuedAt: task.updatedAt });
      notify("Assigned to " + recipient.name + ". The task stays queued until started.");
      pick("");
      aim("");
    }, (e) => {
      notify(e instanceof Error ? e.message : "Could not assign the task.");
    }, () => {
      lock(false);
    });
  };
  const parts = goals.flatMap((g) => {
    const ongoing = g.portions.some((p) => p.dispatchState !== "completed");
    return g.portions.map((p) => ({ p, g, ongoing }));
  });
  const flow = new Map<string, { from: string; to: string; back: boolean }>();
  const work = new Map<string, { n: number; done: number; title: string; working: boolean }>();
  for (const { p, g, ongoing } of parts) {
    if (g.status !== "approved" || p.execution?.paused) continue;
    const back = p.dispatchState === "completed";
    const returned = Date.parse(p.execution?.finished ?? "");
    const recent = back && Number.isFinite(returned) && now >= returned && now - returned < 10000;
    const view = p.startedTaskId ? runs.byTask.get(p.startedTaskId)?.view : undefined;
    const working =
      p.dispatchState === "running" &&
      !!view &&
      ["Starting", "Running"].includes(view.label) &&
      !p.dispatchError?.startsWith("Waiting for the original provider");
    if (working || recent) {
      const id = JSON.stringify([g.managerAgentId, p.agentId]);
      if (working || !flow.has(id)) flow.set(id, { from: g.managerAgentId, to: p.agentId, back });
    }
    if (!ongoing && !recent) continue;
    const item = work.get(p.agentId) ?? { n: 0, done: 0, title: "", working: false };
    item.n++;
    item.done += Number(back);
    item.working = item.working || working;
    if (working || (!item.title && !back)) item.title = p.title;
    work.set(p.agentId, item);
  }
  const live = new Map<string, string>();
  for (const t of tasks) {
    const run = runs.byTask.get(t.id);
    if (t.agentId && run?.view.tone === "live") live.set(t.agentId, t.title);
  }
  const any = live.size > 0 || [...work.values()].some((w) => w.working);
  const box = ({ x, y }: { x: number; y: number }) => ({ left: x, top: y, width: W, height: H });
  return (
    <div className="space-y-3">
      <section className="bt-panel space-y-3">
        <div className="bt-toolbar">
          <strong>
            {connected ? "Live team" : "Team offline"} · {team.length}
          </strong>
          <select
            aria-label="Focus team"
            className="max-w-full rounded-lg border p-1.5"
            value={focus}
            onChange={(e) => {
              setFocus(e.target.value);
              aim("");
            }}
          >
            <option value="">Entire team</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} and reports
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground">
            Solid · Reports to　 Moving · Delegation
          </span>
        </div>
        <div className="bt-toolbar">
          <select
            className="min-w-0 flex-1 truncate rounded-lg border p-2"
            aria-label="Queued task"
            value={task?.id ?? ""}
            onChange={(e) => {
              pick(e.target.value);
              aim("");
              notify("");
            }}
          >
            <option value="">
              {queue.length
                ? "Choose an unassigned task (" + queue.length + ")"
                : "No unassigned tasks"}
            </option>
            {queue.map((t) => (
              <option value={t.id} key={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          {task && (
            <>
              <span
                draggable={ready}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData(dragType, task.id);
                }}
                className="bt-action cursor-grab"
              >
                <GripVertical size={14} />
                Drag to agent
              </span>
              <select
                aria-label="Available agent"
                disabled={!ready}
                value={recipient?.id ?? ""}
                onChange={(e) => aim(e.target.value)}
                className="max-w-full rounded-lg border p-1.5"
              >
                <option value="">Available agent</option>
                {team
                  .filter((a) => available(a, loads))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
              <button
                className="bt-action"
                type="button"
                onClick={() => void assign()}
                disabled={!recipient || !ready}
              >
                Assign{recipient ? " to " + recipient.name : ""}
              </button>
            </>
          )}
        </div>
        {message && <p role="status">{message}</p>}
        <div className="relative h-[clamp(340px,53vh,670px)] overflow-hidden rounded-xl border">
          <CanvasSurface viewport={viewport} testId="live-team" layerTestId="live-team-layer">
            <svg
              className="pointer-events-none absolute left-0 top-0 overflow-visible"
              width="1"
              height="1"
              aria-hidden="true"
            >
              {edges.map(({ from, to }) => {
                const a = from === ORG_YOU_ID ? you : positions[from],
                  b = positions[to];
                return a && b ? (
                  <path key={to} d={orgEdgePath(a, b).path} className="bt-team-link" />
                ) : null;
              })}
              {connected &&
                [...flow].map(([id, { from, to, back }]) => {
                  const a = positions[from],
                    b = positions[to];
                  if (!a || !b || from === to) return null;
                  const same = b.y === a.y;
                  const x = a.x + W / 2,
                    y = a.y + H / 2;
                  const path = same
                    ? `M${x} ${a.y} Q${(x + b.x + W / 2) / 2} ${a.y - 54} ${b.x + W / 2} ${b.y}`
                    : b.y > a.y
                      ? orgEdgePath(a, b).path
                      : `M${x} ${y} L${b.x + W / 2} ${b.y + H / 2}`;
                  return (
                    <path
                      key={id}
                      className="bt-team-link"
                      data-motion={back ? "back" : "forward"}
                      d={path}
                    />
                  );
                })}
            </svg>
            <div style={box(you)} className="bt-team-node text-center">
              <Network size={19} className="mx-auto text-[var(--bt-accent)]" />
              <strong>Orbit</strong>
            </div>
            {team.map((a) => {
              const job = work.get(a.id);
              const current = live.get(a.id);
              const active = connected && (job?.working || !!current);
              const canDrop = !!task && ready && available(a, loads);
              return (
                <button
                  type="button"
                  key={a.id}
                  style={box(positions[a.id]!)}
                  className="bt-team-node text-left"
                  aria-pressed={a.id === recipient?.id}
                  data-live={active}
                  data-muted={connected && any && !active && !canDrop}
                  onPointerDown={(e) => e.stopPropagation()}
                  onDragOver={(e) => {
                    if (canDrop && e.dataTransfer.types.includes(dragType)) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (canDrop && e.dataTransfer.getData(dragType) === task?.id) aim(a.id);
                  }}
                  onClick={() => open(a.id)}
                >
                  <strong className="truncate">{a.name}</strong>
                  <span className="truncate">
                    {connected ? current || job?.title || a.role : a.role}
                  </span>
                  <span className="truncate text-muted-foreground">
                    {!connected
                      ? "Offline"
                      : active
                        ? "Working"
                        : canDrop
                          ? "Available"
                          : a.status === "idle" && loads.get(a.id)?.active
                            ? "Waiting"
                            : a.status}
                    {job && " · " + job.done + "/" + job.n + " returned"}
                  </span>
                  {job && (
                    <span className="bt-meter">
                      <i style={{ width: (100 * job.done) / job.n + "%" }} />
                    </span>
                  )}
                </button>
              );
            })}
          </CanvasSurface>
        </div>
      </section>
      <TeamInsights {...{ agents, skills, loads, task, open, create }} />
    </div>
  );
}
