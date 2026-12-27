import {AgentEvaluation} from "./AgentEvaluation";
import {macDesktop} from "../../lib/macDefaults";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useOrbitQuery, type Agent, type Improvement, type OrbitApi, type Task } from "../api";
import { nextRun, parseSchedule } from "../automations/schedule";
import { QueryView } from "../overview/controls";
import { isWeeklyReview } from "../workflows/weeklyReview";
import { learningHistory, performanceTrend } from "./learning";

const load = (api: OrbitApi) => Promise.all([api.routines.list(), api.memory.list()]);
const categories = ["All", "Reviews", "Decisions", "Memory"] as const;
const percent = (value: number | null) => value === null ? "—" : Math.round(value) + "%";

export function PerformanceSummary({ tasks, agents, now }: {
  tasks: readonly Task[];
  agents: readonly Agent[];
  now: number;
}) {
  const [agent, setAgent] = useState("");
  const { current, previous, change } = performanceTrend(
    agent ? tasks.filter((task) => task.agentId === agent) : tasks, now,
  );
  return (
    <section className="grid gap-2 text-xs tabular-nums" aria-label="Agent performance">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Last 7 days</h3>
        <select aria-label="Filter performance by agent" className="max-w-full rounded-md border bg-background px-2 py-1"
          value={agent} onChange={(event) => setAgent(event.target.value)}>
          <option value="">All agents</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Success", percent(current.success)], ["Done", current.done], ["Failed", current.failed],
          ["Rating", current.rating === null ? "Unrated" : current.rating.toFixed(1) + "/5 · " + current.rated + " rated"],
        ].map(([label, value]) => (
          <div key={label}><span className="text-muted-foreground">{label}</span>
            <div className="text-sm font-semibold">{value}</div>
          </div>
        ))}
      </div>
      {current.total > 0 && <div className="h-1.5 overflow-hidden rounded-full bg-[var(--orbit-danger)]" aria-hidden="true">
        <div className="h-full bg-[var(--orbit-success)]" style={{ width: current.success + "%" }} />
      </div>}
      <p className="text-muted-foreground">
        {current.total === 0 ? "No finished tasks this week. " : ""}
        Previous 7 days · {previous.done} done · {previous.failed} failed · {percent(previous.success)}
        {change !== null && " (" + (change > 0 ? "+" : "") + change + " percentage points this week)"}
      </p>
      <p className="text-muted-foreground">Success counts done tasks out of done and failed tasks, by last update. Pending work is excluded.</p>
      {macDesktop && <AgentEvaluation agent={agent} agents={agents}/>}
    </section>
  );
}

export function LearningHistory({ tasks, agents, items, onReview }: {
  tasks: readonly Task[];
  agents: readonly Agent[];
  items: readonly Improvement[];
  onReview: (item: Improvement) => void;
}) {
  const query = useOrbitQuery(["memory", "routines"], load);
  const [filter, setFilter] = useState<(typeof categories)[number]>("All");
  const [limit, setLimit] = useState(6);
  const now = Date.now();
  return (
    <div className="grid gap-4 border-t py-4">
      <PerformanceSummary tasks={tasks} agents={agents} now={now} />
      <QueryView query={query} what="learning history">{([routines, memories]) => {
        const history = learningHistory(tasks, routines, items, memories)
          .filter((entry) => filter === "All" || filter === entry.category);
        return (
          <section aria-label="Learning history" className="grid min-w-0 gap-2 border-t pt-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Learning history</h3>
              <div className="flex flex-wrap gap-1">
                {categories.map((option) => <button type="button" key={option} aria-pressed={filter === option}
                  className="rounded-md px-2 py-1 hover:bg-muted aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                  onClick={() => { setFilter(option); setLimit(6); }}>{option}</button>)}
              </div>
            </div>
            {routines.filter(isWeeklyReview).map((routine) => {
              const next = nextRun(parseSchedule(routine.schedule), new Date(now));
              return <p key={routine.id} className="text-muted-foreground">
                Weekly review · {routine.paused ? "Paused" : !routine.agentId ? "Needs an agent" : next ? "Next " + next.toLocaleString() : routine.schedule}
              </p>;
            })}
            {!history.length && <p>No entries yet.</p>}
            <ol className="divide-y">
              {history.slice(0, limit).map(({ key, title, at, detail, improvement, taskId, category }) => (
                <li key={key} className="grid gap-1 py-2 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <strong>{title}</strong>
                    <time className="text-muted-foreground">{new Date(at).toLocaleString()}</time>
                  </div>
                  <p className="line-clamp-3">{detail}</p>
                  {improvement && <button type="button" className="w-fit underline" onClick={() => onReview(improvement)}>View change</button>}
                  {taskId && <Link className="w-fit underline" to="/orbit/work" search={{ tab: "board" }} hash={taskId}>Open review task</Link>}
                  {category === "Memory" && <Link className="w-fit underline" to="/orbit/memory" search={{ tab: "facts" }}>Open Memory</Link>}
                </li>
              ))}
            </ol>
            {history.length > limit && <button type="button" className="justify-self-start underline" onClick={() => setLimit(limit + 12)}>Show more</button>}
          </section>
        );
      }}</QueryView>
    </div>
  );
}
