import { activityWindow } from "./activityWindow";
import { LegendList } from "@legendapp/list/react";
import { useCheckout } from "./checkoutReview";
import { Inspect } from "../ui/ReviewPanel";
import { useMemo, useEffect, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as DateTime from "effect/DateTime";
import { useVisibleThreadShells } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useOrbitQuery, type Project, type OrbitApi } from "../api";

const roster = (api: OrbitApi) => api.agents.list();
type Event = {
  path: string;
  time: number;
  kind: string;
  id: ThreadId;
  name: string;
  writing: boolean;
  assignment?: { task: string; run: string };
};
const activityKey = (e: Event) => JSON.stringify([e.id, e.path, e.kind]);
function relative(root: string, input: string) {
  const prefix = root.replace(/\/$/, "") + "/";
  const path = input.startsWith(prefix) ? input.slice(prefix.length) : input.replace(/^\.\//, "");
  if (!path || path.startsWith("/") || path.split("/").includes("..")) return "";
  return path;
}
export function useFileEvents(project: Project, environmentId: EnvironmentId) {
  const threads = useVisibleThreadShells();
  const agents = useOrbitQuery(["agents"], roster);
  const runs = useEnvironmentQuery(serverEnvironment.taskRuns({ environmentId, input: {} }));
  const ids = JSON.stringify(
    threads
      .filter(
        (t) =>
          t.environmentId === environmentId &&
          t.projectId === project.id &&
          !t.archivedAt &&
          !t.deletedAt &&
          (!t.worktreePath || t.worktreePath === project.path),
      )
      .map((t) => t.id),
  );
  const items = useAtomValue(
    useMemo(
      () =>
        Atom.make((get) =>
          (JSON.parse(ids) as ThreadId[]).map((id) => ({
            id,
            entries: get(
              environmentThreadDetails.visibleTurnItemsAtom(scopeThreadRef(environmentId, id)),
            ),
          })),
        ),
      [ids, environmentId],
    ),
  );
  return useMemo(() => {
    const evidence: Event[] = [];
    const names = new Map(agents.data?.map((a) => [a.id, a.name]));
    const sources = new Map(
      threads.filter((t) => t.environmentId === environmentId).map((t) => [t.id, t]),
    );
    const byThread = new Map((runs.data?.runs ?? []).toReversed().map((r) => [r.threadId, r]));
    for (const { id, entries } of items) {
      const shell = sources.get(id);
      const run = byThread.get(id);
      const seen = new Set<string>();
      for (let i = entries.length - 1; i >= 0; i--) {
        const { item, visibility } = entries[i]!;
        if (visibility !== "local" || !["running", "completed"].includes(item.status)) continue;
        const writing = item.type === "file_change" || item.type === "checkpoint";
        const reads =
          item.type === "command_execution"
            ? /^\s*(?:cat|head|tail)\s+(?:--\s+)?([^\s|;&<>$`'"]+)\s*$/.exec(item.input)?.[1]
            : undefined;
        const files =
          item.type === "file_change"
            ? item.changes?.length
              ? item.changes.map((c) => c.path)
              : [item.fileName]
            : item.type === "checkpoint"
              ? item.files.map((f) => f.path)
              : reads
                ? [reads]
                : [];
        if (!files.length) continue;
        const time = DateTime.toEpochMillis(item.updatedAt);
        const name =
          run && time >= Date.parse(run.startedAt)
            ? run.routing?.name || names.get(run.agentId ?? "")
            : null;
        for (const f of files) {
          const path = relative(project.path, f);
          if (!path || seen.has(path + writing)) continue;
          seen.add(path + writing);
          const live =
            item.status === "running" &&
            shell?.source.latestRunId === item.runId &&
            shell?.source.status === "running";
          evidence.push({
            path,
            time,
            kind: live ? (writing ? "Editing" : "Reading") : writing ? "Edited" : "Read",
            id,
            name: name || shell?.title || "Project chat",
            writing,
            ...(run && name ? { assignment: { task: run.taskId, run: run.id } } : {}),
          });
        }
      }
    }
    return evidence.sort((a, b) => b.time - a.time);
  }, [items, runs.data, threads, agents.data, project.path, environmentId]);
}
export function FileActivity({
  project,
  environmentId,
  open,
}: {
  project: Project;
  environmentId: EnvironmentId;
  open: (path: string) => void;
}) {
  const events = useFileEvents(project, environmentId);
  const state = useCheckout(project.id, false);
  const threads = useVisibleThreadShells().filter(
    (t) => t.environmentId === environmentId && t.projectId === project.id,
  );
  const [limit, expand] = useState(40);
  const [expanded, toggle] = useState(false);
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) tick(Date.now());
    }, 30000);
    return () => clearInterval(t);
  }, []);
  const { recent, paths, shared } = useMemo(() => activityWindow(events, now), [events, now]);
  const navigate = useNavigate();
  async function inspect(threadId: ThreadId) {
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    useRightPanelStore.getState().open(scopeThreadRef(environmentId, threadId), "diff");
  }
  const renderEvent = (e: Event) => (
    <div className="bt-toolbar border-t py-1" key={activityKey(e)}>
      <button type="button" className="truncate text-left underline" onClick={() => open(e.path)}>
        {shared.has(e.path) ? "Overlap · " : ""}
        {e.path}
      </button>
      <span>
        {e.name} · {e.kind} · {new Date(e.time).toLocaleTimeString()}
      </span>
      {e.assignment && <Inspect area="tasks" id={e.assignment.task} compact />}
      {e.assignment && (
        <Link
          className="bt-action"
          to="/orbit/work"
          search={{ tab: "board", run: e.assignment.run }}
          hash={e.assignment.task}
        >
          Review task
        </Link>
      )}
      <button type="button" className="bt-action" onClick={() => void inspect(e.id)}>
        Inspect changes
      </button>
    </div>
  );
  return (
    <details className="text-xs" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary className="cursor-pointer text-muted-foreground">
        {state === null ? (
          "Ownership unavailable · "
        ) : state?.writers.length ? (
          <strong className="text-[var(--bt-accent)]">
            Checkout busy ·{" "}
            {threads.find((t) => t.id === state.writers[0]?.thread)?.title ?? "Active writer"}{" "}
            ·{" "}
          </strong>
        ) : null}
        File activity · {paths.size} edited in 10 min{" "}
        {shared.size > 0 && (
          <strong className="text-[var(--bt-accent)]"> · {shared.size} overlapping paths</strong>
        )}
      </summary>
      {!!state?.writers.length && (
        <p>
          Saving is paused while another writer holds this checkout.{" "}
          {state.clean
            ? "Start a separate worktree to work in parallel."
            : "Review pending changes before creating a worktree."}
        </p>
      )}
      {expanded && !!state?.edits.length && (
        <div className="max-h-40 overflow-auto">
          <p>Latest Orbit edits on changed files</p>
          {state.edits.slice(0, limit).map((edit) => {
            const thread = threads.find((t) => t.id === edit.thread);
            return (
              <div className="bt-toolbar" key={edit.path}>
                <button
                  className="truncate underline"
                  type="button"
                  onClick={() => open(edit.path)}
                >
                  {edit.path}
                </button>
                {edit.previous && <strong>Overlapping edits</strong>}
                {thread ? (
                  <button
                    className="bt-action"
                    type="button"
                    onClick={() => void inspect(thread.id)}
                  >
                    {thread.title} · Compare changes
                  </button>
                ) : edit.thread === "workspace-editor" ? (
                  "Workspace editor"
                ) : (
                  "Earlier chat"
                )}
              </div>
            );
          })}
        </div>
      )}
      <p className="py-2">
        Observed activity in loaded project chats. Compare overlapping edits before continuing. Use
        the chat’s diff and checkpoint controls to review or restore work.
      </p>
      {expanded &&
        (recent.length > 40 ? (
          <div className="flex h-52 flex-col">
            <LegendList<Event>
              data={recent}
              estimatedItemSize={40}
              drawDistance={120}
              keyExtractor={activityKey}
              renderItem={({ item }) => renderEvent(item)}
            />
          </div>
        ) : (
          <div className="max-h-52 overflow-auto">{recent.map(renderEvent)}</div>
        ))}
      {limit < (state?.edits.length ?? 0) && (
        <button className="bt-action" type="button" onClick={() => expand((n) => n + 40)}>
          Load more activity
        </button>
      )}
    </details>
  );
}
