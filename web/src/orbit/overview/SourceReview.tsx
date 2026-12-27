import { lazy, Suspense, useCallback, useState, useMemo } from "react";
import { Link } from "@tanstack/react-router";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { checkRecords } from "@orbit/shared/runEvidence";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { useVisibleThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { environmentThreadDetails } from "~/state/threads";
import { useOrbitQuery, type OrbitApi, type Workspace, type Project } from "../api";
import { readWorkspaceChoice } from "./workspaceChoice";
import { WorkspaceChanges } from "./WorkspaceChanges";
import { GitHistory } from "./GitHistory";
import { ReleaseChecklist, useCheckout } from "./checkoutReview";
import { useFileEvents } from "./FileActivity";

const GitActions = lazy(() => import("~/components/GitActionsControl"));
const loadProjects = (api: OrbitApi) => api.projects.list();
function Checks({
  environmentId,
  threadId,
  inputs,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  inputs: string | null;
}) {
  const ref = useMemo(() => scopeThreadRef(environmentId, threadId), [environmentId, threadId]);
  const entries = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(ref));
  const checks = checkRecords(
    entries.filter((e) => e.visibility === "local"),
    { currentRevision: inputs },
  );
  return (
    <section className="space-y-2">
      <div className="bt-toolbar">
        <strong>Recorded checks in this chat</strong>
        <Link
          className="underline"
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId }}
        >
          Review chat and checkpoints
        </Link>
      </div>
      <p className="text-muted-foreground">
        Only checks tied to the current working files count as passed. Review staged changes
        separately.
      </p>
      {checks.length ? (
        checks.slice(-8).map((c, i) => (
          <div className="break-words" key={i}>
            {c.result === "failed"
              ? "Failed"
              : c.result === "stale"
                ? "Stale"
                : inputs && c.revision === inputs && c.result === "passed"
                  ? "Passed"
                  : "Unconfirmed"}{" "}
            · <code>{c.command}</code>
          </div>
        ))
      ) : (
        <p>No loaded checks · Verification unknown</p>
      )}
    </section>
  );
}
export function SourceReview({
  workspace: ws,
  project,
  environmentId,
  reload,
}: {
  workspace: Workspace;
  project: Project;
  environmentId: EnvironmentId;
  reload: () => void;
}) {
  const [view, set] = useState("Changes");
  const [group, choose] = useState("");
  const [chat, select] = useState("");
  const snapshot = useCheckout(project.id, view === "Release review");
  const [byOwner, sortOwner] = useState(false);
  const threads = useVisibleThreadShells().filter(
    (t) =>
      t.environmentId === environmentId &&
      t.projectId === project.id &&
      !t.archivedAt &&
      !t.deletedAt,
  );
  const current = threads.find((t) => t.id === chat && !t.worktreePath);
  const events = useFileEvents(project, environmentId);
  const { review, changeCount } = ws;
  const partial = changeCount != null && changeCount > ws.changes.length;
  const teams = new Map<string, Set<string>>();
  for (const e of events)
    if (e.writing) {
      const people = teams.get(e.path) ?? new Set<string>();
      people.add(e.name);
      teams.set(e.path, people);
    }
  for (const edit of snapshot?.edits ?? []) {
    const names = teams.get(edit.path) ?? new Set<string>();
    names.add(
      threads.find((t) => t.id === edit.thread)?.title ??
        (edit.thread === "workspace-editor" ? "Workspace editor" : "Earlier chat"),
    );
    teams.set(edit.path, names);
  }
  const groups = new Map<string, (typeof ws.changes)[number][]>();
  for (const c of ws.changes) {
    const root = byOwner
      ? [...(teams.get(c.path) ?? ["Unattributed"])].sort().join(" + ")
      : c.path.includes("/")
        ? c.path.split("/")[0]!
        : "Root files";
    const list = groups.get(root) ?? [];
    list.push(c);
    groups.set(root, list);
  }
  const changes = groups.get(group) ?? ws.changes;
  const hash = review?.head;
  const known = changeCount != null && !!review;
  const conflicts = review?.conflicts;
  const total = changeCount ?? ws.changes.length;
  const sections = ["Changes", "History", "Commit groups", "Worktrees", "Release review"];
  return (
    <div className="space-y-3 text-xs">
      <div className="bt-toolbar">
        <strong>{ws.branch || "Branch unavailable"}</strong>
        <span>
          {known ? total + " changed" : "Git status unavailable"} ·{" "}
          {review?.behind != null
            ? ws.ahead + " ahead · " + review.behind + " behind"
            : "Upstream unknown"}
        </span>
        <button className="bt-action" type="button" onClick={reload}>
          Refresh Git
        </button>
        <Link className="underline" to="/orbit/workspace" search={{ git: project.id }}>
          Workspace
        </Link>
      </div>
      {ws.changes.some((c) => c.hunks.some((h) => h.lines.length >= 200)) && (
        <p>Large diff sections are limited to 200 lines. Inspect the complete changes locally.</p>
      )}
      {partial && (
        <p role="status">
          Showing {ws.changes.length} of {total} status entries. New directories may contain
          multiple files.
        </p>
      )}
      {!!conflicts?.length && (
        <div role="alert" className="break-words text-[var(--bt-accent)]">
          Resolve before committing · {conflicts.join(", ")}
        </div>
      )}
      <div className="bt-choice">
        {sections.map((s) => (
          <button key={s} type="button" aria-pressed={s === view} onClick={() => set(view)}>
            {s}
          </button>
        ))}
      </div>
      {view === "Changes" && known && <WorkspaceChanges changes={ws.changes} people={teams} />}
      {view === "History" && <GitHistory log={ws.log} />}
      {view === "Commit groups" && (
        <>
          <p>
            <label>
              <input
                type="checkbox"
                checked={byOwner}
                onChange={(e) => {
                  sortOwner(e.target.checked);
                  choose("");
                }}
              />{" "}
              Group by observed contributor
            </label>{" "}
            · Review dependencies before staging. Selecting a group only filters the diff.
          </p>
          <div className="flex flex-wrap gap-1">
            <button
              className="bt-action"
              type="button"
              aria-pressed={!group}
              onClick={() => choose("")}
            >
              All
            </button>
            {[...groups].map(([name, files]) => (
              <button
                type="button"
                className="bt-action"
                aria-pressed={group === name}
                key={name}
                onClick={() => choose(name)}
              >
                {name} · {files.length}
              </button>
            ))}
          </div>
          {known && <WorkspaceChanges key={group} changes={changes} people={teams} />}
        </>
      )}
      {view === "Worktrees" && (
        <div className="space-y-2">
          {review?.worktrees?.length ? (
            review.worktrees.map((t) => (
              <div className="space-y-1 break-all border-t py-2" key={t.path}>
                <strong>
                  {t.branch || "Detached"}
                  {t.locked ? " · Locked" : ""}
                </strong>
                <p>{t.path}</p>
                {threads
                  .filter((s) => (s.worktreePath ?? project.path) === t.path)
                  .map((s) => (
                    <Link
                      className="mr-3 underline"
                      key={s.id}
                      to="/$environmentId/$threadId"
                      params={{ threadId: s.id, environmentId }}
                    >
                      {s.title} · {s.source.status}
                    </Link>
                  ))}
              </div>
            ))
          ) : (
            <p>No worktree information available.</p>
          )}
        </div>
      )}
      {view === "Release review" && (
        <div className="space-y-2 leading-relaxed">
          <p>{hash ? "HEAD · " + hash : "No revision available"}</p>
          <p>
            {!known
              ? "Status unknown"
              : total
                ? total + " status entries to review"
                : "Working tree clean"}{" "}
            · {conflicts ? conflicts.length + " conflicts" : "Conflict check unavailable"} ·{" "}
            {review?.behind == null
              ? "No tracking data"
              : review.behind
                ? "Behind upstream"
                : "No incoming commits recorded"}
          </p>
          {current ? (
            <Checks
              threadId={current.id}
              environmentId={environmentId}
              inputs={snapshot?.writers.length ? null : (snapshot?.inputs ?? null)}
            />
          ) : (
            <p>Select a project chat below to inspect recorded checks.</p>
          )}
          <ReleaseChecklist
            key={JSON.stringify([environmentId, project.id, snapshot?.revision])}
            project={project.id}
            name={project.name}
            environmentId={environmentId}
            state={snapshot}
            head={hash}
          />
          <Link className="ml-3 underline" to="/settings/about">
            Orbit app releases and rollback
          </Link>
        </div>
      )}
      <div className="bt-toolbar border-t pt-2">
        <select
          className="max-w-full truncate rounded border p-1"
          value={current?.id ?? ""}
          aria-label="Main checkout chat for Git actions"
          onChange={(e) => select(e.target.value)}
        >
          <option value="">Select a main checkout chat for Git actions</option>
          {threads
            .filter((t) => !t.worktreePath)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
        </select>
        {current && (
          <Suspense fallback="Loading Git…">
            <GitActions
              key={current.id}
              activeThreadRef={{ threadId: current.id, environmentId }}
              gitCwd={project.path}
              compact
              showChanges={false}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
function LocalReview({
  project,
  environmentId,
}: {
  project: Project;
  environmentId: EnvironmentId;
}) {
  const load = useCallback((api: OrbitApi) => api.workspace.get(project.id), [project.id]);
  const result = useOrbitQuery(["projects"], load);
  if (result.error)
    return (
      <button type="button" onClick={result.reload}>
        {result.error.message} · Retry
      </button>
    );
  return result.data ? (
    <SourceReview
      key={result.data.review?.head}
      workspace={result.data}
      project={project}
      environmentId={environmentId}
      reload={result.reload}
    />
  ) : (
    <p>Reading checkout…</p>
  );
}
export function SourceWorkspace() {
  const env = usePrimaryEnvironmentId();
  const projects = useOrbitQuery(["projects"], loadProjects);
  const [choice, set] = useState(readWorkspaceChoice);
  const [open, show] = useState(false);
  const choices = projects.data?.filter((p) => !p.archived && !p.missing) ?? [];
  const selected = choices.find((p) => p.id === choice) ?? choices[0];
  if (!selected || !env) return null;
  return (
    <section className="bt-panel space-y-2">
      <div className="bt-toolbar">
        <button
          className="bt-action"
          type="button"
          aria-expanded={open}
          onClick={() => show(!open)}
        >
          {open ? "Hide local review" : "Review local changes"}
        </button>
        <select
          aria-label="Local checkout"
          className="max-w-full truncate text-xs"
          value={selected.id}
          onChange={(e) => {
            set(e.target.value);
            show(true);
          }}
        >
          {choices.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {open && (
        <LocalReview
          key={JSON.stringify([selected.id, env])}
          project={selected}
          environmentId={env}
        />
      )}
    </section>
  );
}
