import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {macDesktop} from "../../lib/macDefaults";
import { openActivity } from "./activity";
import { OrbitPortrait } from "../../motion/OrbitPortrait";
import { WorkBeam } from "../../motion/OrbitMotion";
import { assignments, type Assignment } from "./orchestration";
import "./orchestration.css";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import {
  AuthOrchestrationOperateScope,
  type Goal,
  type TaskRun,
  type ThreadId,
} from "@orbit/contracts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ActivityIcon,
  NetworkIcon,
  PlusIcon,
  MinusIcon,
  BellDotIcon,
  LayersIcon,
  SquareIcon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrbitQuery, type OrbitApi } from "../api";
import { useTaskRunViews } from "../helpers/useTaskRunViews";
import { Card, Section, StatusDot } from "../ui";

const loadTasksAndAgents = (api: OrbitApi) => Promise.all([api.tasks.list(), api.agents.list()]);

export function ActiveRunsSection({
  scope,
  setScope,
  onboarding = false,
  action,
  runs,
  goals,
  projects,
}: {
  scope: string;
  setScope: (id: string) => void;
  readonly onboarding?: boolean;
  readonly action?: ReactNode;
  runs: readonly TaskRun[];
  goals: readonly Goal[];
  projects: readonly { environmentId: string; id: string; title: string }[];
}) {
  const environmentId = usePrimaryEnvironmentId();
  const [filter, setFilter] = useState<"all" | "running" | "waiting" | "failed">("all");
  const { ready, byTask } = useTaskRunViews();
  const query = useOrbitQuery(["tasks", "agents"], loadTasksAndAgents);
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    label: "stop active run",
  });
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const title = "Live orchestration";

  const [zoom, setZoom] = useState(100);
  const choices = projects.filter(
    (p) => p.environmentId === environmentId && runs.some((r) => r.projectId === p.id),
  );
  const project = choices.some((p) => p.id === scope) ? scope : "";
  const [tasks, agents] = query.status === "ready" ? query.data : [[], []];
  const { roots, nodes, active, failed, idle } = assignments(
    tasks,
    agents,
    goals,
    runs,
    byTask,
    project,
    filter,
  );
  const showHandoff = macDesktop && !project && !nodes.length && filter === "all";
  const history = useEnvironmentQuery(
    showHandoff && environmentId
      ? serverEnvironment.taskRuns({ environmentId, input: { history: { limit: 10 } } })
      : null,
  );
  const lastRun = showHandoff ? history.data?.runs.find(r => r.history?.available && r.history.status !== "running") : undefined;
  const running = active.filter((n) => n.tone === "live");
  const waiting = active.filter((n) => n.tone === "warn");
  const filters = [
    {
      id: "all",
      label: "All active",
      count: active.length,
      icon: LayersIcon,
      color: "text-muted-foreground",
    },
    {
      id: "running",
      label: "Running",
      count: running.length,
      icon: ActivityIcon,
      color: "text-(--orbit-live)",
    },
    {
      id: "waiting",
      label: "Waiting",
      count: waiting.length,
      icon: BellDotIcon,
      color: "text-(--orbit-warn)",
    },
    {
      id: "failed",
      label: "Failed",
      count: failed.length,
      icon: BellDotIcon,
      color: "text-(--orbit-danger)",
    },
  ] as const;
  useVoiceActions(
    !ready || environmentId === null || query.status !== "ready"
      ? []
      : filters.map((filter) => ({
          phrases: ["show " + filter.label + " runs"],
          run: () => {
            setFilter(filter.id);
            return filter.count + " " + filter.label + " runs";
          },
        })),
  );
  const navigate = useNavigate();
  const canStop = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const shown = nodes.filter(
    (n) =>
      active.includes(n) &&
      (filter === "all" || n.tone === (filter === "running" ? "live" : "warn")),
  );
  const [layout, setLayout] = useLocalStorage("orbit:orchestration-view", null, Schema.NullOr(Schema.Boolean));
  const [localList, setLocalList] = useState(false);
  const independent = nodes.length > 0 && nodes.every(n => n.tone === "warn" && !n.children.length);
  const linear = macDesktop ? layout ?? independent : localList;
  const setLinear = macDesktop ? setLayout : setLocalList;
  const announced = useRef<string | null>(null);
  const order = JSON.stringify([
    environmentId,
    project,
    filter,
    nodes.map((n) => [n.id, n.run, n.thread]),
  ]);
  const reordered = () => announced.current !== null && announced.current !== order;
  const stale = "The graph changed. Say read orchestration graph before choosing a number.";
  const changeZoom = (step: number) => {
    const value = step ? Math.min(150, Math.max(60, zoom + step)) : 100;
    setZoom(value);
    return value + " percent";
  };
  useVoiceTarget(
    JSON.stringify([environmentId, project, filter, nodes.map((n) => [n.id, n.thread])]),
  );
  useVoiceActions(
    !ready || environmentId === null || query.status !== "ready"
      ? []
      : [
          {
            phrases: ["read active runs"],
            run: () => {
              announced.current = order;
              return (
                shown.length +
                " active runs. " +
                shown.map((n) => n.agent + ". " + n.title + ". " + n.label).join(". ")
              );
            },
          },
          {
            phrases: ["read orchestration graph"],
            run: () => {
              announced.current = order;
              return (
                nodes
                  .map((n, i) => i + 1 + ". " + n.agent + ". " + n.title + ". " + n.label)
                  .join(". ") || "No assignments"
              );
            },
          },
          { phrases: ["zoom in graph"], run: () => changeZoom(10) },
          { phrases: ["zoom out graph"], run: () => changeZoom(-10) },
          { phrases: ["reset graph zoom"], run: () => changeZoom(0) },
          {
            phrases: ["show all projects on graph"],
            run: () => {
              setScope("");
              return "All projects";
            },
          },
          ...choices.map((p) => ({
            phrases: ["show project " + p.title + " on graph"],
            run: () => {
              setScope(p.id);
              return p.title;
            },
          })),
          ...nodes.map((node, i) => ({
            phrases: [
              "open graph node " + (i + 1),
              ...(shown.includes(node) ? ["open active run " + (shown.indexOf(node) + 1)] : []),
            ],
            run: async () => {
              if (reordered()) return stale;
              if (node.thread)
                await navigate({
                  to: "/$environmentId/$threadId",
                  params: { environmentId, threadId: node.thread as ThreadId },
                });
              else await navigate({ to: "/orbit/work", search: { tab: "board" }, hash: node.id });
              return "Opened " + node.title;
            },
          })),
        ],
  );
  const [chosen, choose] = useState<string | null>(null);
  const identity = (n: Assignment) => JSON.stringify([environmentId, n.id, n.run, n.thread]);
  const selected = nodes.find((n) => identity(n) === chosen);
  const [reviewStop, review] = useState<string | null>(null);
  function trace(node: Assignment) {
    const path = [node.agent + " · " + node.title + " · " + node.label];
    const visited = new Set([node.id]);
    let parent = node.parent;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      const item = nodes.find((n) => n.id === parent);
      if (!item) {
        path.unshift("Parent outside this view");
        break;
      }
      path.unshift(item.agent + " · " + item.title);
      parent = item.parent;
    }
    return (
      path.join(" → ") +
      (node.children.length
        ? ". Delegated to " +
          node.children.map((child) => child.agent + " · " + child.label).join(", ")
        : "")
    );
  }
  const inspect = (n: Assignment) => {
    review(null);
    choose(identity(n));
    return trace(n);
  };
  useVoiceTarget(selected ? identity(selected) : null);
  useVoiceActions([
    {
      phrases: ["show graph list", "show orchestration list"],
      run: () => {
        setLinear(true);
        return "Orchestration list.";
      },
    },
    {
      phrases: ["show graph view"],
      run: () => {
        setLinear(false);
        return "Graph view.";
      },
    },
    ...nodes.map((n, i) => ({
      phrases: [
        "select graph node " + (i + 1),
        ...(shown.includes(n) && n.run ? ["select active run " + (shown.indexOf(n) + 1)] : []),
      ],
      run: () => (reordered() ? stale : inspect(n)),
    })),
    {
      phrases: ["trace this request", "trace selected assignment"],
      run: () => (selected ? trace(selected) : "Select a graph node first."),
    },
    {
      phrases: ["show the failed step", "show failed step"],
      run: () => {
        setFilter("failed");
        if (failed.length === 1) return inspect(failed[0]!);
        return failed.length
          ? "Several failed steps. " + failed.map((n) => n.agent + " · " + n.title).join(". ")
          : "No failed step in this view.";
      },
    },
    ...(selected
      ? [
          {
            phrases: ["open its chat"],
            run: async () => {
              if (!environmentId || !selected.thread) return "No linked chat on this machine.";
              await navigate({
                to: "/$environmentId/$threadId",
                params: { environmentId, threadId: selected.thread as ThreadId },
              });
              return "Opened " + selected.title;
            },
          },
          {
            phrases: ["close graph details"],
            run: () => {
              choose(null);
              return "Details closed.";
            },
          },
          {
            phrases: ["show branch activity"],
            run: () => {
              openActivity(selected.task ? "task:" + selected.task : "processes", environmentId);
              return "Activity on the assignment machine. Say read processes.";
            },
          },
        ]
      : []),
  ]);
  useConfirmedAction(
    "home.interrupt",
    ["stop selected run", "stop this assignment"],
    selected?.run &&
      selected.active &&
      selected.thread &&
      canStop &&
      !stoppingId &&
      environmentId &&
      ready &&
      query.status === "ready"
      ? {
          revision: JSON.stringify([environmentId, selected.run, selected.thread]),
          preview: "Interrupt " + selected.agent + " working on " + selected.title + "?",
          confirm: "stop run",
          execute: async () => {
            if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
              return "Operate permission required.";
            const result = await interruptTurn({
              environmentId,
              input: { threadId: selected.thread as ThreadId },
            });
            return result._tag === "Failure"
              ? "Unable to interrupt this run."
              : "Interruption requested.";
          },
        }
      : null,
  );
  if (!ready || environmentId === null || query.status !== "ready") {
    return (
      <Section title={title} action={action}>
        <Card className="text-[length:var(--orbit-text-body)] text-muted-foreground">
          {environmentId === null || query.status === "error"
            ? "Activity unavailable."
            : "Loading activity…"}
        </Card>
      </Section>
    );
  }
  const empty = {
    all: "Ready for your next request",
    running: "No agents running.",
    waiting: "No agents waiting.",
    failed: "No failed assignments.",
  }[filter];

  const stop = async (threadId: string) => {
    if (stoppingId !== null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    setStoppingId(threadId);
    await (async () => {
      await interruptTurn({ environmentId, input: { threadId: threadId as ThreadId } });
    })().finally(() => {
      setStoppingId(null);
    });
  };

  function renderNode(node: Assignment): ReactNode {
    const origin = roots.includes(node) && node.thread && node.task;
    const step = origin
      ? byTask.get(node.id)?.text?.trim() || (node.children.length ? "Team lead" : "Open chat")
      : node.title;
    const index = nodes.indexOf(node) + 1;
    const content = (
      <>
        <span className="flex items-center gap-2">
          <span className="grid size-5 shrink-0 place-items-center rounded-md bg-[var(--orbit-live-soft)] text-xs font-semibold text-[var(--orbit-live)] tabular-nums">
            {index}
          </span>
          <strong className="truncate font-semibold">{node.agent}</strong>
        </span>
        <span className="block truncate text-xs text-muted-foreground">{step}</span>
      </>
    );
    const hint = node.agent + " · " + node.title + " · " + node.label;
    return (
      <li key={node.id} data-live={node.tone === "live"}>
        <div
          className={
            "orbit-assignment rounded-(--surface-radius) border bg-card text-sm " +
            (node === selected ? "ring-2 ring-primary" : "")
          }
        >
          {node.thread ? (
            <Link
              className="block space-y-1 rounded-lg hover:underline"
              title={hint}
              to="/$environmentId/$threadId"
              params={{ environmentId: environmentId!, threadId: node.thread as ThreadId }}
            >
              {content}
            </Link>
          ) : (
            <Link
              className="block space-y-1 rounded-lg hover:underline"
              title={hint}
              to="/orbit/work"
              search={{ tab: "board" }}
              hash={node.id}
            >
              {content}
            </Link>
          )}
          <div className="mt-2 flex min-h-6 items-center justify-between gap-1">
            {node.tone === "live" ? (
              <WorkBeam>
                <StatusDot label={node.label} tone={node.tone} />
              </WorkBeam>
            ) : (
              <StatusDot label={node.label} tone={node.tone} />
            )}
            <button
              className="text-xs underline"
              aria-label={"Trace " + node.title}
              onClick={() => inspect(node)}
            >
              Trace
            </button>
            {node.active && node.run && node.thread && (
              <Button
                size="orbit"
                variant="outline"
                aria-label={"Stop " + node.agent + " · " + node.title}
                disabled={!canStop || stoppingId !== null}
                onClick={() => {
                  inspect(node);
                  review(identity(node));
                }}
              >
                <SquareIcon aria-hidden />
                {stoppingId === node.thread ? "Stopping…" : "Stop"}
              </Button>
            )}
          </div>
        </div>
        {node.children.length > 0 && <ul>{node.children.map(renderNode)}</ul>}
      </li>
    );
  }
  return (
    <Section
      title={title}
      icon={<NetworkIcon className="size-4 text-(--orbit-live)" aria-hidden />}
      action={action}
    >
      <Card className="min-w-0 overflow-hidden p-0 sm:p-0" data-testid="orchestration-graph">
        <div
          data-empty-tools={!choices.length && !nodes.length && filter === "all"}
          className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-xs"
        >
          <button
            className="rounded-lg border px-2 py-1"
            aria-pressed={linear}
            onClick={() => setLinear(!linear)}
          >
            {linear ? "Graph" : "List"}
          </button>
          {choices.length > 0 && (
            <select
              className="max-w-full truncate rounded-md border bg-card p-1.5 sm:max-w-48"
              aria-label="Graph project"
              value={project}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="">All projects</option>
              {choices.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
          {active.length > 0 || filter !== "all" ? (
            <div role="group" aria-label="Filter active runs" className="flex flex-wrap gap-1">
              {filters.map(({ id, label, count, icon: Icon, color }) => (
                <button
                  key={id}
                  aria-pressed={filter === id}
                  className="flex items-center gap-1 rounded-md p-1.5 hover:bg-muted aria-pressed:bg-muted"
                  onClick={() => setFilter(id)}
                >
                  <Icon aria-hidden className={"size-3.5 " + color} />
                  {label} {count}
                </button>
              ))}
            </div>
          ) : (
            <span className="text-muted-foreground">
              {idle && roots.length ? "No active runs · Latest assignment" : "No active runs"}
            </span>
          )}
          {!linear && nodes.length > 0 && (
            <div className="ml-auto flex items-center">
              <button
                className="rounded p-1.5 hover:bg-muted"
                aria-label="Zoom out graph"
                disabled={zoom <= 60}
                onClick={() => changeZoom(-10)}
              >
                <MinusIcon className="size-4" />
              </button>
              <button
                className="w-12 tabular-nums"
                aria-label="Reset graph zoom"
                onClick={() => changeZoom(0)}
              >
                {zoom}%
              </button>
              <button
                className="rounded p-1.5 hover:bg-muted"
                aria-label="Zoom in graph"
                disabled={zoom >= 150}
                onClick={() => changeZoom(10)}
              >
                <PlusIcon className="size-4" />
              </button>
            </div>
          )}
        </div>
        {selected && (
          <section
            aria-label="Assignment trace"
            className="flex flex-wrap items-center gap-3 border-b bg-muted/30 p-3 text-xs"
          >
            <span className="min-w-0 flex-1 break-words">{trace(selected)}</span>
            {selected.thread && environmentId && (
              <Link
                className="underline"
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: selected.thread as ThreadId }}
              >
                Chat
              </Link>
            )}
            <button
              onClick={() =>
                openActivity(selected.task ? "task:" + selected.task : "processes", environmentId)
              }
              className="underline"
            >
              Activity
            </button>
            {reviewStop === identity(selected) &&
              selected.active &&
              selected.run &&
              selected.thread &&
              canStop && (
                <Button
                  size="xs"
                  disabled={!!stoppingId}
                  onClick={() => {
                    review(null);
                    void stop(selected.thread!);
                  }}
                >
                  Confirm stop
                </Button>
              )}
            <button
              onClick={() => {
                review(null);
                choose(null);
              }}
            >
              Close
            </button>
          </section>
        )}
        {linear && (
          <ol aria-label="Orchestration list" className="max-h-[60dvh] divide-y overflow-auto">
            {nodes.map((n, i) => (
              <li key={n.id}>
                <button
                  className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 rounded-md px-4 py-3 text-left text-sm hover:bg-muted md:grid-cols-[minmax(0,1fr)_18%_22%_5rem]"
                  onClick={() => {
                    if (macDesktop && n.task && n.tone === "warn") {
                      void navigate({ to: "/orbit/work", search: { tab: "inbox" }, hash: n.task });
                    } else inspect(n);
                  }}
                >
                  <span className="font-medium [overflow-wrap:anywhere]"><span className="sr-only">{i + 1}. </span>{n.title}</span>
                  <span className="truncate text-muted-foreground">{n.agent}</span>
                  <span className="text-xs">{n.label}</span>
                  <span className="text-right font-medium text-[var(--mac-accent,currentColor)]">{macDesktop && n.task && n.tone === "warn" ? "Review" : "Trace"}</span>
                </button>
              </li>
            ))}
            {!nodes.length && <li className="p-3">{empty}</li>}
          </ol>
        )}
        <div
          style={linear ? { display: "none" } : undefined}
          className={macDesktop && !running.length ? "orbit-stage flex max-h-[40dvh] min-h-40 overflow-auto" : "orbit-stage flex max-h-[68dvh] min-h-[clamp(18rem,46dvh,38rem)] overflow-auto"}
          role="region"
          aria-label="Assignment graph"
          tabIndex={0}
        >
          {lastRun && !nodes.length && environmentId ? (
            <div className="my-auto max-w-lg space-y-2 px-7 py-6">
              <span className="text-xs text-muted-foreground">Latest handoff · {new Date(lastRun.startedAt).toLocaleString()}</span>
              <h3 className="line-clamp-2 text-xl font-semibold tracking-tight">{lastRun.history?.title}</h3>
              <Link className="text-sm text-[var(--mac-accent)]" to="/$environmentId/$threadId" params={{ environmentId,threadId:lastRun.threadId }} search={{run:lastRun.id}}>{lastRun.history?.status} · Open in chat ↗</Link>
            </div>
          ) : nodes.length > 0 ? (
            <ul className="orbit-tree m-auto p-5" style={{ zoom: zoom / 100 }}>
              {roots.map((node) =>
                node.task && node.thread ? (
                  <li key={node.id}>
                    <Link
                      to="/orbit/work"
                      search={{ tab: "board" }}
                      hash={node.task}
                      title={node.title}
                      className="orbit-assignment rounded-(--surface-radius) border bg-card text-sm hover:border-primary"
                    >
                      <span className="text-xs font-medium text-muted-foreground">Task</span>
                      <strong className="mt-1 line-clamp-2 break-words font-medium">
                        {node.title}
                      </strong>
                      <time
                        className="mt-2 block text-xs text-muted-foreground"
                        dateTime={node.updated}
                      >
                        {new Date(node.updated).toLocaleString(undefined, {
                          month: "short",
                          day: "numeric",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </time>
                    </Link>
                    <ul>{renderNode(node)}</ul>
                  </li>
                ) : (
                  renderNode(node)
                ),
              )}
            </ul>
          ) : (
            <div className="orbit-ready m-auto flex w-full flex-col items-center gap-2 p-5 text-center text-sm">
              {filter === "all" ? (
                <OrbitPortrait />
              ) : (
                <NetworkIcon aria-hidden className="mb-2 size-9 text-(--orbit-live)" />
              )}
              <strong className="text-base font-semibold">{empty}</strong>
              {filter === "all" ? (
                <>
                  <span className="text-xs text-muted-foreground">
                    As your team works, you’ll see each assignment and handoff here.
                  </span>
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-4">
                    {!onboarding && (
                      <Button render={<Link to="/" />} size="orbit">
                        <PlusIcon aria-hidden />
                        Open chat
                      </Button>
                    )}
                    {!macDesktop && <Link
                      className="text-muted-foreground hover:text-foreground hover:underline underline-offset-4"
                      to="/orbit/work"
                      search={{ tab: "board" }}
                    >
                      Open board
                    </Link>}
                  </div>
                </>
              ) : (
                <button className="underline" onClick={() => setFilter("all")}>
                  Show all
                </button>
              )}
            </div>
          )}
        </div>
      </Card>
    </Section>
  );
}
