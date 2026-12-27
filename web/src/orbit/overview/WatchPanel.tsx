import { runUiTask } from "~/lib/runUiTask";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  type PersonalHint,
  type WatchReport,
  type PersonalWatch,
} from "@orbit/contracts";
import { useEffect, useRef, useState } from "react";
import { useHiddenThreadKeys, useProjects } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { macDesktop } from "../../lib/macDefaults";
import { useQuietHours } from "../voice/narration";
import type { useAssistance } from "./Assistance";

type Assistance = ReturnType<typeof useAssistance>;
type Action =
  | "scan"
  | "read"
  | "observe"
  | "suggest"
  | "draft"
  | "off"
  | "advance"
  | "undo"
  | "goal"
  | "clear"
  | "dismiss"
  | "snooze"
  | "useful"
  | "open";
type Changes = {
  action: Action;
  project?: string;
  revision?: number;
  title?: string;
  id?: string;
  due?: string;
  total?: number;
};
const changed = "orbit.personal.watch.changed";
export function useWatchAccess(state: Assistance) {
  const { prefs, env } = state;
  const operate = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const settings = useEnvironmentScope(env, AuthSettingsWriteScope);
  const hidden = useHiddenThreadKeys();
  const teamQuiet = useQuietHours();
  const prefix = env + "\0";
  return macDesktop && env && operate && settings
    ? JSON.stringify({
        ...(prefs.focus ? { focus: prefs.focus } : {}),
        paused: !!prefs.off,
        quiet: !!prefs.quiet || teamQuiet,
        muted: !!prefs.muted?.includes("Automation"),
        related: !!prefs.related,
        hidden: Array.from(hidden)
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length)),
      })
    : "";
}
async function send(access: string, command: Changes, signal?: AbortSignal): Promise<WatchReport> {
  if (!access) throw new Error("Access unavailable");
  const response = await fetch("/api/rag/personal-watch", {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...JSON.parse(access), ...command }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? "Project access or settings changed. Reopen this section before continuing."
        : "Could not update project monitoring.",
    );
  return response.json();
}
export function useWatchPulse(state: Assistance) {
  const access = useWatchAccess(state);
  const active = state.prefs.monitor && !state.prefs.off;
  useEffect(() => {
    if (!access || !active) return;
    const controller = new AbortController();
    let pending = false;
    async function scan() {
      if (pending || controller.signal.aborted) return;
      pending = true;
      await runUiTask(async () => {
        await send(access, { action: "scan" }, controller.signal);
      }, () => {
      }, () => {
        pending = false;
      });
    }
    void scan();
    const timer = window.setInterval(() => void scan(), 45000);
    window.addEventListener("focus", scan);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", scan);
    };
  }, [access, active]);
}

export function useWatchRefresh() {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const refresh = () => setVersion((n) => n + 1);
    window.addEventListener(changed, refresh);
    return () => window.removeEventListener(changed, refresh);
  }, []);
  return version;
}
export async function watchFeedback(
  access: string,
  item: PersonalHint,
  action: "dismiss" | "snooze" | "useful" | "open",
) {
  if (!item.watch || !item.project || !access) return;
  await send(access, { action, project: item.project, id: item.id, revision: item.watch.revision });
  window.dispatchEvent(new Event(changed));
}

const control = "text-left text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const input = "max-w-full min-w-0 rounded border bg-background px-1.5 py-1 text-foreground";
function Objective({
  scope,
  save,
  disabled,
}: {
  scope: PersonalWatch;
  save: (changes: Changes) => void;
  disabled: boolean;
}) {
  const g = scope.goal;
  return g ? (
    <section className="grid gap-1">
      <strong className="text-foreground [overflow-wrap:anywhere]">{g.title}</strong>
      <span>
        {g.done}/{g.total} milestones · Due {g.due}
      </span>
      <div className="h-1 overflow-hidden rounded-full bg-muted">
        <div
          className="h-full bg-[var(--orbit-live)]"
          style={{ width: (g.done / g.total) * 100 + "%" }}
        />
      </div>
      <p>{g.next}</p>
      <div className="flex flex-wrap gap-3">
        {g.done < g.total && (
          <button
            type="button"
            className={control}
            disabled={disabled}
            onClick={() => save({ action: "advance" })}
          >
            Complete milestone
          </button>
        )}
        {!!g.done && (
          <button
            type="button"
            className={control}
            disabled={disabled}
            onClick={() => save({ action: "undo" })}
          >
            Undo milestone
          </button>
        )}
        <button
          type="button"
          className="hover:underline"
          disabled={disabled}
          onClick={() => save({ action: "clear" })}
        >
          Clear objective
        </button>
      </div>
    </section>
  ) : (
    <details>
      <summary className="cursor-pointer">Track a personal objective</summary>
      <form
        className="mt-2 grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          save({
            action: "goal",
            title: String(data.get("title")).trim(),
            total: Number(data.get("total")),
            due: String(data.get("due")),
          });
        }}
      >
        <input
          className={input}
          placeholder="What do you want to finish?"
          aria-label="Personal objective"
          name="title"
          maxLength={100}
          required
        />
        <div className="flex flex-wrap gap-2">
          <label>
            Milestones{" "}
            <input
              className={input + " w-16"}
              type="number"
              min="1"
              max="10000"
              defaultValue={1}
              name="total"
              required
            />
          </label>
          <label>
            Due <input className={input} type="date" name="due" required />
          </label>
        </div>
        <button type="submit" disabled={disabled} className={control}>
          Save objective
        </button>
      </form>
    </details>
  );
}
export function WatchPanel({ state }: { state: Assistance }) {
  const access = useWatchAccess(state);
  const projects = useProjects().filter((p) => p.environmentId === state.env);
  const [chosen, setChosen] = useState("");
  const [result, setResult] = useState<WatchReport | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const serial = useRef(0);
  const minute = Math.floor(state.now / 60000);
  useEffect(() => {
    if (!open || !access) return;
    const controller = new AbortController();
    const token = ++serial.current;
    void send(access, { action: "read" }, controller.signal)
      .then((data) => {
        if (token === serial.current) setResult(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Monitoring unavailable. Reopen to refresh.");
      });
    return () => controller.abort();
  }, [access, open, minute]);
  if (!access) return null;
  const project =
    projects.find((p) => p.id === chosen) ??
    projects.find((p) => p.id === state.prefs.focus) ??
    projects[0];
  const scope = result?.scopes.find((s) => s.project === project?.id);
  async function save(change: Changes) {
    if (!scope || busy) return;
    ++serial.current;
    setBusy(true);
    setError("");
    await runUiTask(async () => {
      const saved = await send(access, {
        ...change,
        project: scope.project,
        revision: scope.revision,
      });
      setResult(saved);
      const monitor = saved.scopes.some((p) => p.mode !== "off");
      if (!!state.prefs.monitor !== monitor) state.update((p) => ({ ...p, monitor }));
      window.dispatchEvent(new Event(changed));
    }, (e) => {
      setError(e instanceof Error ? e.message : "Change unavailable");
    }, () => {
      setBusy(false);
    });
  }
  return (
    <details
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        setError("");
      }}
      className="border-t border-border/70 pt-2"
    >
      <summary className="cursor-pointer">Project monitoring and objectives</summary>
      <div className="mt-2 grid min-w-0 gap-2 leading-relaxed">
        <select
          className={input}
          aria-label="Project to monitor"
          value={project?.id ?? ""}
          disabled={busy}
          onChange={(e) => {
            setChosen(e.currentTarget.value);
            setError("");
          }}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        {error && <p role="alert">{error}</p>}
        {result && !scope?.available && <p>Choose an active project to start monitoring.</p>}
        {scope?.available && (
          <>
            <p>
              Group watched pull requests, signed build events and schedule failures on this Mac.
              Pausing suggestions pauses monitoring. Cross-project comparisons require continuity in
              both projects.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {scope.mode === "off" ? (
                <button
                  type="button"
                  className={control}
                  disabled={busy || state.prefs.off}
                  onClick={() => void save({ action: "observe" })}
                >
                  Start observing
                </button>
              ) : (
                <>
                  <strong>
                    {scope.mode === "observe"
                      ? "Observation only"
                      : scope.mode === "draft"
                        ? "Local drafts enabled"
                        : "Suggestions only"}
                  </strong>
                  {scope.mode === "observe" ? (
                    <button
                      type="button"
                      className={control}
                      disabled={busy}
                      onClick={() => void save({ action: "suggest" })}
                    >
                      Show suggestions
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={control}
                      disabled={busy}
                      onClick={() => void save({ action: "observe" })}
                    >
                      Observe only
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    className="hover:underline"
                    onClick={() => void save({ action: "off" })}
                  >
                    Stop and clear objective
                  </button>
                </>
              )}
            </div>
            {scope.mode === "suggest" && (
              <details>
                <summary className="cursor-pointer">Local build diagnosis</summary>
                <p className="my-1">
                  For seven days, prepare one local checklist per failing revision reported in the
                  last day in this project. No commands, model calls, external messages or file
                  changes.
                </p>
                <button
                  type="button"
                  className={control}
                  disabled={busy || state.prefs.off || state.prefs.muted?.includes("Automation")}
                  onClick={() => void save({ action: "draft" })}
                >
                  Allow local drafts for 7 days
                </button>
              </details>
            )}
            {scope.mode === "draft" && (
              <div>
                <p>
                  Build diagnostics only · Approved {new Date(scope.approved).toLocaleString()} ·
                  Expires {new Date(scope.expires).toLocaleString()}
                </p>
                <button
                  type="button"
                  className={control}
                  disabled={busy}
                  onClick={() => void save({ action: "suggest" })}
                >
                  Revoke and cancel queued drafts
                </button>
              </div>
            )}
            {scope.mode !== "off" && (
              <>
                <Objective
                  key={scope.project}
                  scope={scope}
                  disabled={busy || !!state.prefs.off}
                  save={(c) => void save(c)}
                />
                <p>
                  {scope.open} open · {scope.queued} queued · {scope.suppressed} duplicates grouped
                  · {scope.resolved} resolved · {scope.useful} useful · {scope.dismissed} dismissed
                  {scope.resolutionMinutes != null
                    ? " · Mean resolution " + scope.resolutionMinutes + " min"
                    : ""}{" "}
                  · Last 30 days
                </p>
              </>
            )}
            {!!scope.history.length && (
              <details>
                <summary className="cursor-pointer">Recent decisions</summary>
                <ul className="mt-1 grid gap-1">
                  {scope.history.map((row, i) => (
                    <li key={i}>
                      {new Date(row.at).toLocaleString()} · {row.event}
                      {row.key ? " · " + row.key : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </details>
  );
}
