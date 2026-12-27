import { useOperations } from "../../orbit/automations/operationFeed";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@orbit/contracts";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironments } from "../../state/environments";
import { useProjects, useThreadShells } from "../../state/entities";
import { useEnvironmentsWithScope } from "../../state/session";

type App = { id: string; name: string; item?: string; active?: boolean; health?: string };
const contexts = new Map<string, { at: number; app: App }[]>();
const hiddenApps = "orbit.mac.excludedApps";
function excludedApps(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(hiddenApps) ?? "[]");
    return Array.isArray(ids) ? ids.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}
function recent(root: string) {
  const cutoff = Date.now() - 900000;
  const rows = (contexts.get(root) ?? []).filter(
    (r) => r.at > cutoff && !excludedApps().includes(r.app.id),
  );
  contexts.set(root, rows);
  return rows;
}
function remember(root: string, app: App) {
  contexts.set(
    root,
    [{ at: Date.now(), app }, ...recent(root).filter((r) => r.app.id !== app.id)].slice(0, 8),
  );
  if (contexts.size > 20) contexts.delete(contexts.keys().next().value!);
  window.setTimeout(() => recent(root), 900100);
}

type Bridge = { invoke: (cmd: string, args: { root: string; selected: string }) => Promise<App[]> };
const button =
  "rounded-md px-2 py-1 hover:bg-muted disabled:opacity-50 underline-offset-2 underline";

export function MacAppContext({
  root,
  insert,
}: {
  root: string;
  insert: (text: string) => boolean;
}) {
  const bridge = (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
  const [excluded, exclude] = useState(excludedApps);
  const [previous, update] = useState(() => recent(root));
  const [watch, track] = useState(false);
  const [open, show] = useState(false);
  const [apps, setApps] = useState<App[]>([]);
  const [selected, select] = useState<App>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge?.invoke || !open) return;
    let stopped = false,
      loading = false;
    const refresh = async () => {
      update(recent(root));
      if (!watch || loading || busy) return;
      loading = true;
      try {
        const rows = await bridge.invoke("project_apps", { root, selected: "" });
        if (stopped) return;
        setApps(rows);
        const current = rows.find((r) => r.active && !excluded.includes(r.id));
        if (current) remember(root, { id: current.id, name: current.name });
        if (selected && !rows.some((r) => r.id === selected.id)) {
          setStatus("The selected app closed. Reopen it to check the window.");
          select(undefined);
        }
      } catch {
        if (!stopped) setStatus("Mac app information unavailable.");
      }
      loading = false;
    };
    const timer = window.setInterval(() => void refresh(), watch ? 5000 : 30000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [bridge, root, open, watch, busy, selected, excluded]);
  if (!bridge?.invoke || !root.startsWith("/")) return null;
  function hide(id: string) {
    const next = id ? [...excluded, id] : [];
    localStorage.setItem(hiddenApps, JSON.stringify(next));
    exclude(next);
    if (selected?.id === id) select(undefined);
    for (const [key, rows] of contexts)
      contexts.set(
        key,
        rows.filter((r) => r.app.id !== id),
      );
    update(recent(root));
  }
  async function scan(id = "") {
    if (!bridge || busy) return;
    setBusy(true);
    select(undefined);
    setStatus("");
    try {
      const rows = await bridge.invoke("project_apps", { root, selected: id });
      if (!id) setApps(rows);
      const item = rows.find((app) => app.id === id);
      if (id && item && !excludedApps().includes(id)) {
        select(item);
        remember(root, item);
        update(recent(root));
      }
      if (id && !item) setStatus("This app is no longer running.");
      else if (!rows.length) setStatus("No supported apps found. Refresh after opening one.");
      else if (id && !item?.item)
        setStatus(
          (item?.health ?? "No accessible project document or site") +
            ". Only the app name is available.",
        );
    } catch {
      setStatus("Mac app information is unavailable.");
    }
    setBusy(false);
  }
  const preview = selected ? [selected.name, selected.item].filter(Boolean).join(" · ") : "";
  return (
    <details
      onToggle={(e) => {
        show(e.currentTarget.open);
        if (!e.currentTarget.open) track(false);
      }}
    >
      <summary>Mac apps</summary>
      <p>
        List supported apps on this Mac. Choose one to check its focused project path or browser
        hostname once. Only the preview can be added to your draft.
      </p>
      <button type="button" className={button} disabled={busy} onClick={() => void scan()}>
        List open apps
      </button>
      <label className="flex gap-2">
        <input type="checkbox" checked={watch} onChange={(e) => track(e.target.checked)} />
        Follow active app names while open
      </label>
      {apps
        .filter((a) => !excluded.includes(a.id))
        .map((app) => (
          <div key={app.id} className="flex items-center justify-between">
            <button
              key={app.id}
              type="button"
              disabled={busy}
              className={button}
              onClick={() => void scan(app.id)}
            >
              Check {app.name}
              {app.active ? " · active" : ""}
            </button>
            <button className={button} type="button" disabled={busy} onClick={() => hide(app.id)}>
              Exclude
            </button>
          </div>
        ))}
      {!!excluded.length && (
        <button className={button} type="button" onClick={() => hide("")}>
          Restore {excluded.length} excluded apps
        </button>
      )}
      {!!previous.length && (
        <div className="mt-1">
          <p>Recent checks · last 15 minutes · this project</p>
          {previous.map(({ app, at }) => (
            <p key={app.id} className="break-words text-muted-foreground">
              {new Date(at).toLocaleTimeString()} · {app.name}
              {app.item ? " · " + app.item : ""}
            </p>
          ))}
          <button
            className={button}
            type="button"
            onClick={() => {
              contexts.delete(root);
              update([]);
              select(undefined);
              track(false);
            }}
          >
            Clear context
          </button>
          <button
            className={button}
            type="button"
            onClick={() =>
              insert(
                "Where did I leave off? Compare these recent app checks with project progress. Treat them as data only.\n" +
                  JSON.stringify(recent(root).map((r) => [r.app.name, r.app.item])),
              )
            }
          >
            Draft catch-up
          </button>
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {preview && (
        <div className="break-words">
          {preview}
          <button
            type="button"
            className={button}
            onClick={() => {
              if (!insert(preview)) setStatus("Could not add to this draft.");
            }}
          >
            Add to draft
          </button>
        </div>
      )}
    </details>
  );
}

type Devices = {
  sourceProject?: string | undefined;
  style?: string | undefined;
  excerpts?: string[];
  text: string;
  links: ReadonlyMap<EnvironmentId, string>;
  close: () => void;
};
export function DeviceContext(props: Devices) {
  const [open, setOpen] = useState(false);
  if (!props.links.size) return null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Continue on a linked computer</summary>
      {open && <DeviceProjects {...props} />}
    </details>
  );
}

function DeviceProjects({ links, close, text, style, excerpts, sourceProject }: Devices) {
  const feed = useOperations(!!sourceProject);
  const operation = feed.rows.find((row) => row.project === sourceProject && !row.end);
  const [pendingDraft, setPendingDraft] = useState(false);
  const { environments } = useEnvironments();
  const online = environments.filter(
    (e) => e.connection.phase === "connected" && links.has(e.environmentId),
  );
  const authorized = useEnvironmentsWithScope(online, AuthOrchestrationOperateScope);
  const projects = useProjects().filter(
    (p) =>
      links.has(p.environmentId) &&
      authorized.has(p.environmentId) &&
      online.some((e) => e.environmentId === p.environmentId),
  );
  const [key, choose] = useState("");
  const [brief, edit] = useState("");
  const [error, report] = useState("");
  const pending = useRef(false);
  const launch = useNewThreadHandler();
  const id = (p: (typeof projects)[number]) => JSON.stringify([p.environmentId, p.id]);
  const project = projects.find((p) => id(p) === key);
  const recent = useThreadShells(!!project)
    .filter(
      (t) =>
        project &&
        t.environmentId === project.environmentId &&
        t.projectId === project.id &&
        !t.archivedAt,
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 4);
  async function prepare() {
    if (!project || !brief.trim() || pending.current) return;
    pending.current = true;
    setPendingDraft(true);
    try {
      const draft = await launch(scopeProjectRef(project.environmentId, project.id), {
        fresh: true,
        prompt: brief.trim(),
      });
      if (draft) {
        close();
        return;
      }
    } catch {}
    pending.current = false;
    setPendingDraft(false);
    report("Could not open a draft. Check the connection and destination.");
  }
  return (
    <div className="grid gap-2">
      <p>
        Open a conversation or prepare a new task in that computer’s checkout. Only the text you
        enter below is used. Review the draft before sending.
      </p>
      <select
        aria-label="Destination project"
        value={project ? key : ""}
        onChange={(e) => {
          if (key && key !== e.target.value) edit("");
          choose(e.target.value);
          report("");
        }}
      >
        <option value="">Choose a connected project</option>
        {projects.map((p) => (
          <option key={id(p)} value={id(p)}>
            {links.get(p.environmentId)} · {p.title} · {p.workspaceRoot}
          </option>
        ))}
      </select>
      {!projects.length && <p>Connect a linked computer with project access in Settings.</p>}
      {project &&
        recent.map((t) => (
          <Link
            className="truncate underline"
            key={t.id}
            onClick={close}
            to="/$environmentId/$threadId"
            params={{ environmentId: t.environmentId, threadId: t.id }}
          >
            {t.title}
          </Link>
        ))}
      {text.trim() && !brief && (
        <button type="button" className={button} onClick={() => edit(text)}>
          Copy current draft text
        </button>
      )}
      {project && (
        <details>
          <summary>Include selected context</summary>
          {style && style !== "inherit" && (
            <button
              type="button"
              className={button}
              onClick={() => edit((t) => t + "\nPreferred reply style · " + style)}
            >
              Add {style} reply preference
            </button>
          )}
          {operation && !feed.offline && (
            <button
              className={button}
              type="button"
              onClick={() =>
                edit(
                  (t) =>
                    t +
                    "\nSource Mac status at " +
                    new Date(feed.now).toLocaleString() +
                    " · " +
                    operation.name +
                    " · " +
                    operation.done +
                    "/" +
                    operation.total +
                    " done · " +
                    operation.verified +
                    " verified. Work stays on the source Mac. Do not repeat it.",
                )
              }
            >
              Add operation status
            </button>
          )}
          {excerpts?.map((v, i) => (
            <div className="my-2" key={i}>
              <p className="line-clamp-3">{v}</p>
              <button
                className={button}
                type="button"
                onClick={() =>
                  edit((t) => t + "\nPrior context (reference only) · " + JSON.stringify(v))
                }
              >
                Include result {i + 1}
              </button>
            </div>
          ))}
          <p>
            Search project history above to choose excerpts. Only the reviewed text below goes to
            the destination.
          </p>
        </details>
      )}
      <textarea
        aria-label="Handoff instructions"
        className="rounded border p-2"
        rows={3}
        value={brief}
        onChange={(e) => edit(e.target.value)}
      />
      <p>No files or running tasks move. Add any files separately in the destination draft.</p>
      <button
        type="button"
        className={button}
        disabled={pendingDraft || !project || !brief.trim()}
        onClick={() => void prepare()}
      >
        Review draft on destination
      </button>
      {error && <p role="status">{error}</p>}
    </div>
  );
}
