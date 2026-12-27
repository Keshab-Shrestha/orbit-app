import { useEffect, useState, useRef, useEffectEvent } from "react";
import { ThreadId, type EnvironmentId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { Switch } from "../ui/switch";
import { scopeThreadRef, scopedThreadKey } from "@orbit/client-runtime/environment";
import { openThreadFindOnQuery } from "./threadFindStore";

type Key = "enabled" | "team" | "facts" | "excluded";
type Entry = {
  occurrences?: number;
  tooLong: boolean;
  id: string;
  thread: string;
  title: string;
  date: string;
  body: string;
  provider: string;
};
type Group = {
  kind?: string;
  agent?: string;
  confidence?: string;
  pending?: boolean;
  verified?: number | null;
  stale?: boolean;
  topic: string;
  title: string;
  fingerprint: string;
  selected: string;
  shared: boolean;
  hidden: boolean;
  conflict: boolean;
  entries: Entry[];
};
type State = {
  enabled: number;
  team: number;
  facts: number;
  chat: boolean;
  excluded: boolean;
  revision: number;
  groups: Group[];
  work?: Array<{
    id: string;
    title: string;
    thread: string;
    updated: string;
    returned: number;
    total: number;
    review: number;
    checked: number;
    agents: Array<{ id: string; name: string; returned: number; checked: number; total: number }>;
  }>;
};
type Update =
  | { change: { key: Key; value: boolean } }
  | { choice: { topic: string; fingerprint: string; selected: string; shared: boolean } };
const button = "rounded-md px-2 py-1 hover:bg-muted disabled:opacity-50 underline-offset-2";
async function requestContinuity(
  project: string,
  thread: string | undefined,
  revision: State["revision"] | undefined,
  update: Update | undefined,
  signal: AbortSignal,
) {
  const response = await fetch("/api/rag/continuity", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project, thread, ...(update ? { revision: revision, ...update } : {}) }),
    signal: signal,
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? "Project context changed. Refresh before choosing again."
        : "Project context unavailable.",
    );
  return (await response.json()) as State;
}

export function ProjectContinuity({
  project,
  thread,
  environment,
  draft,
}: {
  project: string;
  thread: string | undefined;
  environment: EnvironmentId;
  draft?: (text: string) => boolean;
}) {
  const [data, setData] = useState<State>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);
  async function request(update?: Update) {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await requestContinuity(
        project,
        thread,
        data?.revision,
        update,
        controller.signal,
      );
      if (!controller.signal.aborted) setData(result);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : "Could not update project context.");
    }
    if (!controller.signal.aborted) setBusy(false);
  }
  useEffect(() => () => current.current?.abort(), []);
  const refresh = useEffectEvent(() => {
    if (!busy && !error && !document.hidden) void request();
  });
  useEffect(() => {
    if (!expanded || !data?.enabled) return;
    const timer = window.setInterval(refresh, 60000);
    return () => window.clearInterval(timer);
  }, [expanded, data?.enabled]);
  function toggle(key: Key, label: string, hint: string) {
    return (
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="font-medium">{label}</span>
          <p className="mt-0.5 text-muted-foreground">{hint}</p>
        </div>
        <Switch
          size="sm"
          checked={!!data?.[key]}
          aria-label={label}
          disabled={busy || !!error}
          onCheckedChange={(value) => void request({ change: { key, value } })}
        />
      </div>
    );
  }
  function choose(g: Group, selected: string, shared = false) {
    void request({ choice: { topic: g.topic, fingerprint: g.fingerprint, selected, shared } });
  }
  return (
    <details
      className="border-b pb-2"
      onToggle={(event) => {
        setExpanded(event.currentTarget.open);
        if (event.currentTarget.open) void request();
      }}
    >
      <summary className="cursor-pointer font-medium">Project memory &amp; continuity</summary>
      <div className="grid gap-3 pt-3 leading-relaxed">
        {error && (
          <p role="alert">
            {error}{" "}
            <button type="button" className={button} onClick={() => void request()}>
              Refresh
            </button>
          </p>
        )}
        {busy && !data && <p role="status">Reading project settings…</p>}
        {data && (
          <>
            {toggle(
              "enabled",
              "Continue across chats",
              "Send relevant excerpts from this project’s active chats, decisions and goal reports to the selected model. Say “continue where we left off” in a new chat.",
            )}
            {data.chat &&
              toggle(
                "excluded",
                "Exclude this chat",
                "Keep this chat out of project continuity in both directions. Existing note recall has its own switch in Memory.",
              )}
            {!!data.enabled && (
              <>
                {toggle(
                  "facts",
                  "Include matching personal facts",
                  "Only kept facts without a linked chat. They go to the selected chat model and stay out of team assignments.",
                )}
                {toggle(
                  "team",
                  "Share with approved teams",
                  "Approved assignments may receive reports from their goal and decisions you mark for sharing below. Turning this off clears shared selections.",
                )}
                {!!data.work?.length && (
                  <details className="border-t pt-2">
                    <summary className="cursor-pointer font-medium">
                      Approved goals · {data.work.length}
                    </summary>
                    {data.work.map((goal) => (
                      <section key={goal.id} className="mt-2 grid gap-1 rounded-md border p-2">
                        <Link
                          to="/$environmentId/$threadId"
                          params={{
                            environmentId: environment,
                            threadId: ThreadId.make(goal.thread),
                          }}
                          className="truncate underline underline-offset-2"
                        >
                          {goal.title}
                        </Link>
                        <span>
                          {goal.returned} of {goal.total} returned · {goal.checked} checked or
                          reviewed · {goal.review} need review
                        </span>
                        <span className="text-muted-foreground">
                          Manager report · {new Date(goal.updated).toLocaleString()}
                        </span>
                        {goal.agents.map((agent) => (
                          <div
                            className="flex flex-wrap items-center justify-between gap-1"
                            key={agent.id}
                          >
                            <span title={agent.id}>
                              {agent.name} · {agent.returned}/{agent.total} returned ·{" "}
                              {agent.checked} checked
                            </span>
                            {draft && (
                              <button
                                type="button"
                                className={button}
                                disabled={busy}
                                onClick={() => {
                                  if (!draft("Agent memory [" + agent.id + "]: "))
                                    setError("Could not insert into the draft.");
                                }}
                              >
                                Draft agent memory
                              </button>
                            )}
                          </div>
                        ))}
                      </section>
                    ))}
                  </details>
                )}
                <div className="border-t pt-2">
                  <div className="flex items-center justify-between">
                    <strong>Decisions &amp; preferences</strong>
                    <button
                      type="button"
                      className={button}
                      disabled={busy}
                      onClick={() => void request()}
                    >
                      Refresh
                    </button>
                  </div>
                  <p className="text-muted-foreground">
                    Start a message with “Decision [topic]:”, “Constraint [topic]:”, “Goal [topic]:”
                    or “Next step [topic]:”. Say “I prefer concise replies” or use “Preference
                    [topic]:” to suggest a project preference. Preferences require confirmation and
                    stay private to your chats. “Agent memory [agent ID]:” can be shared with that
                    agent after review. Conflicts wait for your choice. Hiding a topic keeps the
                    originals.
                  </p>
                </div>
                {!data.groups.length && (
                  <p className="text-muted-foreground">
                    No decisions or suggestions in active project chats.
                  </p>
                )}
                {data.groups.map((g) => (
                  <details key={g.topic} className="border-t pt-2">
                    <summary className="cursor-pointer break-words">
                      {g.title} ·{" "}
                      {g.hidden
                        ? "Hidden"
                        : g.conflict
                          ? "Choose current"
                          : g.stale
                            ? "Review age"
                            : g.pending
                              ? "Review suggestion"
                              : g.shared
                                ? "Shared"
                                : "Current"}{" "}
                      · {g.entries.length}
                    </summary>
                    <p className="mt-1 text-muted-foreground">
                      {g.confidence} ·{" "}
                      {g.shared
                        ? g.agent
                          ? "Shared with " + g.agent
                          : "Shared with approved teams"
                        : "Project only"}
                      {g.verified != null &&
                        " · Confirmed " + new Date(g.verified).toLocaleDateString()}
                      {g.stale &&
                        (g.pending ? " · Paused after 90 days" : " · At least 90 days old")}
                    </p>
                    {g.entries.map((e) => {
                      const id = ThreadId.make(e.thread);
                      return (
                        <section key={e.id} className="mt-2 rounded-md border p-2">
                          <p className="text-muted-foreground">
                            {g.selected === e.id ? "Current · " : g.selected ? "Superseded · " : ""}
                            {(e.occurrences ?? 1) > 1 && e.occurrences + " mentions · "}
                            {new Date(e.date).toLocaleString()} · {e.provider}
                          </p>
                          <p className="whitespace-pre-wrap break-words py-1">
                            {e.body}
                            {e.tooLong
                              ? "… Shorten this decision to 900 characters for recall."
                              : ""}
                          </p>
                          <Link
                            className="block truncate underline underline-offset-2"
                            to="/$environmentId/$threadId"
                            params={{ environmentId: environment, threadId: id }}
                            onClick={() =>
                              openThreadFindOnQuery(
                                scopedThreadKey(scopeThreadRef(environment, id)),
                                {
                                  query: e.body.trim().slice(0, 24),
                                  start: { entryId: e.id, occurrence: 0 },
                                },
                              )
                            }
                          >
                            {e.title}
                          </Link>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {(g.selected !== e.id || g.stale) && (
                              <button
                                type="button"
                                className={button}
                                disabled={busy || !!error || e.tooLong}
                                onClick={() => choose(g, e.id, g.selected === e.id && g.shared)}
                              >
                                {g.hidden
                                  ? "Restore"
                                  : g.stale && g.entries.length === 1
                                    ? "Reconfirm"
                                    : g.pending
                                      ? g.agent
                                        ? "Confirm agent memory"
                                        : "Confirm preference"
                                      : "Make current"}
                              </button>
                            )}
                            {g.selected === e.id && g.kind !== "preference" && !!data.team && (
                              <button
                                type="button"
                                className={button}
                                disabled={busy || !!error || e.tooLong}
                                onClick={() => choose(g, e.id, !g.shared)}
                              >
                                {g.shared
                                  ? "Stop sharing"
                                  : g.agent
                                    ? "Share with " + g.agent
                                    : "Share with team"}
                              </button>
                            )}
                            {draft && (
                              <button
                                type="button"
                                className={button}
                                disabled={busy}
                                onClick={() => {
                                  const prefix =
                                    e.body
                                      .trim()
                                      .match(
                                        /^(?:decision|constraint|next step|goal|preference|agent memory)(?: \[[^\]\n]+\])?:/i,
                                      )?.[0] ??
                                    (g.kind === "preference"
                                      ? "Preference [" +
                                        g.title.split(" · ").slice(1).join(" · ") +
                                        "]:"
                                      : undefined);
                                  if (prefix && !draft(prefix + " "))
                                    setError("Could not insert into the draft.");
                                }}
                              >
                                Draft correction
                              </button>
                            )}
                          </div>
                        </section>
                      );
                    })}
                    {!g.hidden && (
                      <button
                        type="button"
                        className={button}
                        disabled={busy || !!error}
                        onClick={() => choose(g, "")}
                      >
                        Hide topic from recall
                      </button>
                    )}
                  </details>
                ))}
              </>
            )}
            <p className="text-muted-foreground">
              Changes apply to future recall. They cannot retract text already sent to a provider.
            </p>
          </>
        )}
      </div>
    </details>
  );
}
