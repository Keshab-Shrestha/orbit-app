import { Link } from "@tanstack/react-router";
import { Bot, Plus, Users, Workflow } from "lucide-react";
import { useState } from "react";
import type { Agent, Task } from "../api";
import { ListSearch, ListSection, ListEntry } from "../nav/ContextList";
import { RailPane } from "../nav/RailPane";
import type { AgentLoad } from "./agentLoad";
import { stages, type useDeliveryRoutes } from "./deliveryRoutes";
import { Field, SelectInput } from "./controls";
import { Button } from "../../components/ui/button";

type Team = {
  agents: readonly Agent[];
  tasks: readonly Task[];
  routes: ReturnType<typeof useDeliveryRoutes>;
};
export function SpecialistRail({
  agents,
  tasks,
  routes,
  loads,
  selected,
  open,
  create,
}: Team & {
  loads: ReadonlyMap<string, AgentLoad>;
  selected: string | null;
  open: (id: string) => void;
  create: () => void;
}) {
  const [query, search] = useState("");
  const [delivery, setDelivery] = useState(false);
  const needle = query.trim().toLowerCase();
  const waiting = new Set(tasks.filter((t) => t.state === "needs-you").map((t) => t.agentId));
  const working = new Set(
    agents.filter(
      (a) => a.status !== "paused" && (a.status === "working" || loads.get(a.id)?.active),
    ),
  );
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const groups = new Map<string, React.ReactNode[]>();
  if (delivery) for (const stage of stages) groups.set(stage, []);
  for (const a of agents) {
    const { stage, next } = routes.read(a);
    const dept = a.department?.trim() || (a.tier === "ceo" ? "Leadership" : "Unassigned");
    const target = names.get(next);
    const state =
      a.status === "paused"
        ? "Paused"
        : waiting.has(a.id)
          ? "Waiting"
          : working.has(a)
            ? "Working"
            : a.status === "failed"
              ? "Failed"
              : "Available";
    if (![a.name, a.role, dept, stage, state, target].join(" ").toLowerCase().includes(needle))
      continue;
    const group = delivery ? stage : dept;
    const entries = groups.get(group) ?? [];
    const description =
      delivery && target ? a.role + " → " + target : a.role + " · " + (delivery ? dept : stage);
    entries.push(
      <ListEntry
        key={a.id}
        title={a.name}
        description={description}
        leading={
          <span className="context-avatar" aria-hidden data-load={state.toLowerCase()}>
            {Array.from(a.name)[0]}
          </span>
        }
        tail={<small data-load={state.toLowerCase()}>{state}</small>}
        active={a.id === selected}
        onClick={() => open(a.id)}
      />,
    );
    groups.set(group, entries);
  }
  const visible = [...groups.entries()].filter(([, rows]) => rows.length);
  if (!delivery) visible.sort(([a], [b]) => a.localeCompare(b));
  return (
    <RailPane fallback={null}>
      <ListSearch label="Search specialists" value={query} onChange={search}>
        <button type="button" title="New specialist" aria-label="New specialist" onClick={create}>
          <Plus size={16} />
        </button>
      </ListSearch>
      <div className="context-summary">
        <select
          aria-label="Group specialists by"
          className="min-w-0 max-w-full cursor-pointer bg-transparent text-sidebar-foreground"
          value={delivery ? "stage" : "department"}
          onChange={(e) => setDelivery(e.target.value === "stage")}
        >
          <option value="department">Departments</option>
          <option value="stage">Delivery stages</option>
        </select>
        <span className="ml-auto">{working.size} working</span>
      </div>
      <div className="context-list">
        {visible.map(([group, rows]) => (
          <ListSection
            key={(delivery ? "stage" : "dept") + group}
            title={group}
            icon={delivery ? Workflow : Users}
            count={rows.length}
            searching={!!needle}
          >
            {rows}
          </ListSection>
        ))}
        {!visible.length && (
          <p className="p-2 text-xs text-muted-foreground">
            {needle ? "No matching specialists" : "Add your first specialist with +"}
          </p>
        )}
      </div>
      <Link className="context-entry" to="/orbit/automations" search={{ tab: "bots" }}>
        <Bot size={16} />
        Bug-fix bots
      </Link>
    </RailPane>
  );
}

export function DeliverySettings({
  agents,
  tasks,
  routes,
  agent,
  handoff,
}: Team & { agent: Agent; handoff: (recipient: Agent, task: Task) => void }) {
  const [source, pick] = useState("");
  const done = tasks
    .filter((t) => t.agentId === agent.id && t.state === "done")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const task = source ? done.find((t) => t.id === source) : done[0];
  const { stage, next } = routes.read(agent);
  const others = agents.filter((a) => a.id !== agent.id);
  const target = others.find((a) => a.id === next);
  return (
    <section className="my-3 grid gap-3 rounded-xl border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Delivery stage" htmlFor="specialist-stage">
          <SelectInput
            id="specialist-stage"
            value={stage}
            onChange={(e) => routes.save(agent.id, e.target.value, next)}
          >
            {stages.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </SelectInput>
        </Field>
        <Field label="Hand off to" htmlFor="specialist-next">
          <SelectInput
            id="specialist-next"
            value={target?.id ?? ""}
            onChange={(e) => routes.save(agent.id, stage, e.target.value)}
          >
            <option value="">No handoff</option>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.role}
              </option>
            ))}
          </SelectInput>
        </Field>
      </div>
      {target && done.length > 0 && (
        <>
          <Field label="Completed task" htmlFor="specialist-result">
            <SelectInput
              id="specialist-result"
              value={task?.id ?? ""}
              onChange={(e) => pick(e.target.value)}
            >
              {!task && <option value="">Choose a task</option>}
              {done.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </SelectInput>
          </Field>
          <Button
            size="orbit"
            variant="outline"
            disabled={!task || target.status === "paused"}
            onClick={() => task && handoff(target, task)}
          >
            {target.status === "paused" ? "Recipient paused" : "Prepare handoff"}
          </Button>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Saved on this device.{" "}
        {target && !done.length
          ? "No completed tasks to hand off yet."
          : "You review each follow-up before creating a task."}
      </p>
    </section>
  );
}
