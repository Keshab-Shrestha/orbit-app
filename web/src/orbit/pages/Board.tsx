import { goalDecision } from "../helpers/goalModel";
import {macDesktop} from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import type { ReactNode } from "react";
import { useInbox } from "../inbox/useInbox";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { Plus, Search, Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { orbitPageMeta } from "../orbitPages";
import { useOrbitApi, useOrbitQuery, type NewTask, type Task, type TaskState } from "../api";
import { agentLanes, goalLanes, parseBoardView, type BoardView } from "../helpers/boardViews";
import { AgentLanes } from "../helpers/AgentLanes";
import { BoardViewToggle } from "../helpers/BoardViewToggle";
import { GoalCard } from "../helpers/GoalCard";
import { filterTasks } from "../helpers/boardModel";
import { BoardLane } from "../helpers/BoardLane";
import { ErrorLine, SelectInput, Skeleton, TextInput } from "../helpers/controls";
import { Button } from "../../components/ui/button";
import { agentName } from "../helpers/format";
import { NewGoalDialog } from "../helpers/NewGoalDialog";
import { NewTaskDialog } from "../helpers/NewTaskDialog";
import { TaskCard } from "../helpers/TaskCard";
import { TaskDrawer } from "../helpers/TaskDrawer";
import { canMove, LANE_LABEL, type TaskAction } from "../helpers/transitions";
import { useCardDrag } from "../helpers/useCardDrag";
import { holdsForSplit, SPLIT_FIRST_TEXT } from "../helpers/goalModel";
import { useGoals } from "../helpers/useGoals";
import { useTaskRunViews } from "../helpers/useTaskRunViews";
import { OrbitPage, EmptyState } from "../ui";

const meta = orbitPageMeta("work");
const DESCRIPTION = "Tasks by state and agent.";

export function BoardPage({
  inspectorOnly = false,
  tabs,
  agent,
  view: viewProp,
  sourceRunId,
  onView,
}: {
  readonly inspectorOnly?: boolean;
  readonly tabs?: ReactNode;
  readonly sourceRunId?: string | undefined;
  readonly agent?: string | undefined;
  /** The `view` search value. A link can open a view. */
  readonly view?: BoardView | undefined;
  readonly onView?: (view: BoardView) => void;
} = {}) {
  const waiting = useInbox().counts.attention;
  const api = useOrbitApi();
  const navigate = useNavigate();
  const runViews = useTaskRunViews().byTask;
  const { goals } = useGoals();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const agentId = agent ?? null;
  const [view, setView] = useState<BoardView>(parseBoardView(viewProp));
  const [query, setQuery] = useState("");
  const openId = hash || null;
  const [creating, setCreating] = useState(false);
  const newGoalTrigger = useRef<HTMLButtonElement>(null);
  const [creatingGoal, setCreatingGoal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setOpenId = (id: string | null) => {
    if (macDesktop && !id) {
      void navigate({to:"/orbit/work",search:{tab:"inbox"},replace:true});
      return;
    }
    void navigate({
      to: "/orbit/work",
      search: { tab: "board", view, ...(agentId ? { agent: agentId } : {}) },
      hash: id ?? "",
      replace: id === null,
    });
  };

  useEffect(() => {
    setView(parseBoardView(viewProp));
  }, [viewProp]);

  const load = useCallback(async (client: typeof api) => {
    const [tasks, agents] = await Promise.all([
      client.tasks.list(),
      client.agents.list(),
    ]);
    return { tasks, agents };
  }, []);
  const board = useOrbitQuery(["tasks", "agents"], load);

  const loadDetail = useCallback(
    async (client: typeof api) => {
      if (openId === null) return null;
      try {
        return await client.helpers.taskDetail(openId);
      } catch {
        return null;
      }
    },
    [openId],
  );
  const detail = useOrbitQuery(["tasks"], loadDetail);

  const report = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));
  const move = useCallback(
    (taskId: string, to: TaskState) => {
      // A goal that waits for its split is decided on the goal card, not by moving the task (drag, card button or drawer).
      if (holdsForSplit(goals.find((goal) => goal.goalTaskId === taskId))) {
        setError(SPLIT_FIRST_TEXT);
        return;
      }
      setError(null);
      return api.helpers.moveTask(taskId, to).then(() => undefined, report);
    },
    [api, goals],
  );
  const { drag, onPointerDown, consumeDragClick } = useCardDrag(
    useCallback(
      (taskId, from, to) => {
        if (canMove(from, to)) move(taskId, to);
      },
      [move],
    ),
  );

  const data = board.data;
  const visible = useMemo(
    () => {
      if (!data) return [];
      if (!macDesktop) return filterTasks(data.tasks, data.agents, { agentId, query });
      const proposed = new Set<string>(goals.filter(g=>goalDecision(g)||(g.portions[0]?.supervision&&g.status==="approved")).map(goal => goal.goalTaskId));
      return data.tasks.filter(task => openId ? task.id === openId : proposed.has(task.id));
    },
    [data, agentId, query, goals, openId],
  );
  const laneViews = useMemo(
    () => data ? goalLanes(visible, data.tasks, goals) : [],
    [visible, data, goals],
  );
  const nameOf = (id: string | null) => (id === null ? "Not assigned" : agentName(data?.agents ?? [], id));
  const now = useMemo(() => new Date(), [data]);
  const opened = data?.tasks.find((task) => task.id === openId) ?? null;

  useVoiceActions(inspectorOnly ? [] : [
    ...(["goals","states","agents"] as const).map(mode=>({phrases:["group work by "+mode, ...(mode === "agents" ? ["group work by assignee"] : [])],run:()=>{setView(mode);onView?.(mode);return mode}})),
    {phrases:["read blockers","what is blocking my work"],run:()=>visible.filter(t=>["needs-you","held","failed"].includes(t.state)).map(t=>t.title+". "+t.state+". "+nameOf(t.agentId)).join(". ")||"No blocked tasks in this view."},
    ...goals.map(goal=>({phrases:["read dependencies for "+(data?.tasks.find(t=>t.id===goal.goalTaskId)?.title??goal.goalTaskId)],run:()=>goal.portions.map(p=>p.title+". "+(p.dependsOn?.length?"Depends on "+p.dependsOn.map(i=>goal.portions[i]?.title).join(", "):"Independent")).join(". ")||"No assignments yet."})),
    { phrases: ["search tasks"], prefix: "search tasks", run: value => {
      setQuery(value);
      return value ? "Filtering tasks by " + value : "Showing all tasks";
    } },
    ...visible.map(task => ({
      phrases: ["open task " + task.title],
      run: () => { setOpenId(task.id); return task.title + ". " + task.state; },
    })),
  ]);
  const act = (task: Task, action: TaskAction) => move(task.id, action.to);
  const dropFor = (lane: TaskState): "allowed" | "blocked" | null =>
    drag === null || lane === drag.from ? null : canMove(drag.from, lane) ? "allowed" : "blocked";

  const drawer = opened && data ? (
        <TaskDrawer
          key={opened.id}
          task={opened}
          sourceRunId={sourceRunId}
          detail={detail.data}
          agentName={opened.agentId === null ? null : agentName(data.agents, opened.agentId)}
          tasks={data.tasks}
          agentNameOf={(id) => agentName(data.agents, id)}
          now={now}
          error={error}
          onMove={(to) => move(opened.id, to)}
          onNote={async (text) => {
            setError(null);
            try {
              await api.helpers.addNote(opened.id, text);
            } catch (cause) {
              report(cause);
              throw cause;
            }
          }}
          onRate={async (patch) => {
            setError(null);
            try {
              await api.tasks.update(opened.id, patch);
            } catch (cause) {
              report(cause);
              throw cause;
            }
          }}
          onUndo={(checkpointId) => {
            setError(null);
            api.helpers.undoCheckpoint(opened.id, checkpointId).catch(report);
          }}
          onClose={() => setOpenId(null)}
        />
      ) : null;
  if (inspectorOnly) {
    if (drawer) return drawer;
    return <div role="status" className="rounded-lg border bg-card p-4">
      {board.status === "loading" ? "Loading task…" : "Task unavailable."}
      <Button variant="outline" size="orbit" onClick={() => setOpenId(null)}>Close</Button>
    </div>;
  }
  const body = () => {
    if (board.status === "loading") return <Skeleton lines={4} />;
    if (board.status === "error") return <ErrorLine onRetry={board.reload}>{board.error.message}</ErrorLine>;
    if (macDesktop) {
      if (!visible.length) return <div className="rounded-(--surface-radius) border bg-card p-6">
        <h2 className="font-semibold">{openId ? "This task is unavailable." : "No goal splits to approve"}</h2>
        <Link className="mt-2 inline-block text-sm underline" to="/orbit/work" search={{tab:"inbox"}}>Open Inbox ({waiting})</Link>
      </div>;
      return <div className="mx-auto grid max-w-2xl gap-3">{laneViews.flatMap(lane => lane.entries).map(entry =>
        entry.kind === "goal" ? <GoalCard key={entry.task.id} entry={entry}
          agent={board.data.agents.find(a => a.id === entry.task.agentId) ?? null}
          agentNameOf={nameOf} now={now} tasks={board.data.tasks} dragging={false}
          onOpen={setOpenId} onAction={act}/> : null)}</div>;
    }
    if (board.data.tasks.length === 0) {
      return (
        <EmptyState
          title="No tasks yet"
          description="Choose New task to assign work to an agent."
        />
      );
    }
    return (
      <>
        {visible.length === 0 ? (
          <p className="text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
            No task matches. Clear the search or choose all agents.
          </p>
        ) : null}
        {view === "agents" ? (
          <AgentLanes lanes={agentLanes(visible, board.data.agents, board.data.tasks, agentId)} now={now} onOpen={setOpenId} />
        ) : (
          <div data-board-lanes data-view={view} className={view==="goals"?"flex min-w-0 flex-col gap-4":"grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] items-start gap-3"}>
            {laneViews.filter(group=>view!=="goals"||group.entries.length>0||drag!==null).map(({ lane, entries }) => (
              <BoardLane
                key={lane}
                lane={lane}
                count={entries.length}
                drop={dropFor(lane)}
                over={drag?.over === lane}
              >
                {entries.map((entry) => (
                  <div
                    key={entry.task.id}
                    onPointerDown={(event) => onPointerDown(event, entry.task)}
                    onClickCapture={(event) => {
                      if (consumeDragClick()) event.stopPropagation();
                    }}
                  >
                    {entry.kind==="goal" && view==="goals" && entry.goal?.portions.some(p=>p.dependsOn?.length) && <div className="mb-2 space-y-2 text-xs">
                      <details onPointerDown={e=>e.stopPropagation()}><summary className="cursor-pointer">Dependencies</summary>
                      {entry.goal.portions.map((p,index)=><div className="ml-1 border-l pl-3 pt-2" key={index}>{p.dependsOn?.length?p.dependsOn.map(i=>entry.goal?.portions[i]?.title??"Unknown").join(" + ")+" → ":""}{p.title} · {p.agentName}</div>)}</details>
                    </div>}
                    {entry.kind === "goal" ? (
                      <GoalCard
                        entry={entry}
                        agent={board.data.agents.find((row) => row.id === entry.task.agentId) ?? null}
                        agentNameOf={nameOf}
                        now={now}
                        tasks={board.data.tasks}
                        dragging={drag?.taskId === entry.task.id}
                        onOpen={setOpenId}
                        onAction={act}
                      />
                    ) : (
                      <TaskCard
                        task={entry.task}
                        agentName={entry.task.agentId === null ? null : nameOf(entry.task.agentId)}
                        now={now}
                        dragging={drag?.taskId === entry.task.id}
                        run={runViews.get(entry.task.id)?.view ?? null}
                        onOpen={setOpenId}
                        onAction={act}
                      />
                    )}
                  </div>
                ))}
              </BoardLane>
            ))}
          </div>
        )}
      </>
    );
  };

  return (
    <OrbitPage
      title={macDesktop ? (openId ? "Task review" : "Goal approvals") : meta.label}
      description={macDesktop ? "Review the selected assignment or approve a proposed split." : DESCRIPTION}
      pageId={meta.id} tabs={tabs}
      width="full"
      toolbar={macDesktop ? null :
        <>
          <div className="board-views">
            <BoardViewToggle
              view={view}
              onChange={(next) => {
                setView(next);
                onView?.(next);
              }}
            />
          </div>
          <div className="board-search relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-2 z-10 size-3.5 -translate-y-1/2 text-[var(--orbit-fg-3)]"
            />
            <TextInput
              type="search"
              aria-label="Search tasks"
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="w-32 pl-7 lg:w-44"
            />
          </div>
          <SelectInput
            aria-label="Filter by agent"
            value={agentId ?? ""}
            onChange={(event) => {
              const agent = event.target.value;
              void navigate({
                to: "/orbit/work",
                search: { tab: "board", view, ...(agent ? { agent } : {}) },
                hash,
              });
            }}
            className="board-agent w-32 lg:w-36"
          >
            <option value="">All agents</option>
            {board.data?.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </SelectInput>
          <Button size="orbit" variant="default" onClick={() => setCreating(true)}>
            <Plus aria-hidden="true" />
            <span className="board-action-label">New task</span>
            <span className="board-action-short" aria-hidden="true">Task</span>
          </Button>
          <Button ref={newGoalTrigger} size="orbit" variant="outline" onClick={() => setCreatingGoal(true)}>
            <Target aria-hidden="true" />
            <span className="board-action-label">New goal</span>
            <span className="board-action-short" aria-hidden="true">Goal</span>
          </Button>
        </>
      }
    >
      {error && opened === null ? <ErrorLine>{error}</ErrorLine> : null}
      {body()}
      {drag ? (
        <div
          aria-hidden="true"
          style={{ left: drag.x, top: drag.y, width: drag.width }}
          className="orbit-glass-bar pointer-events-none fixed z-50 rounded-(--surface-radius) border border-[var(--orbit-accent)] p-4 text-[length:var(--orbit-text-caption)]"
        >
          <span className="block truncate font-semibold text-[var(--orbit-fg)]">{drag.title}</span>
          {drag.over !== null && drag.over !== drag.from ? (
            <span className="mt-0.5 block text-[var(--orbit-fg-2)]">
              {canMove(drag.from, drag.over) ? "Move to" : "Cannot move to"} {LANE_LABEL[drag.over]}
            </span>
          ) : null}
        </div>
      ) : null}
      {drawer}
      <NewGoalDialog finalFocus={newGoalTrigger} open={creatingGoal} onClose={() => setCreatingGoal(false)} />
      {creating && data ? (
        <NewTaskDialog
          agents={data.agents}
          onCreate={async (input: NewTask) => {
            await api.tasks.create(input);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </OrbitPage>
  );
}
