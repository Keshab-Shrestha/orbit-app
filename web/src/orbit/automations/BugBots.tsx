import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ThreadId } from "@orbit/contracts";
import {
  botStats,
  type BotConfig,
  type BotSnapshot,
  type BugBot,
  type BugCase,
} from "@orbit/shared/bugBot";
import { Bot, Check, CirclePause, GitPullRequest, Play, Plus, RefreshCw } from "lucide-react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../../components/ui/button";
import { SETTINGS_CARD } from "../../synara/panelStyles";
import { ProjectBots } from "./ProjectBots";

const inputClass =
  "mt-1 block h-8 w-full rounded-lg border border-border bg-background/60 px-2 text-sm text-foreground";
const muted = "text-xs text-muted-foreground";
const action = "text-xs font-medium hover:underline disabled:opacity-50";
const blank: BotConfig = {
  name: "Bug triage",
  project: "",
  worker: "",
  reviewer: "",
  check: "",
  extra: "",
  label: "",
};
type Result = { bot?: string; id?: string; message?: string; diff?: string; sha?: string };
type Send = (fields: Record<string, unknown>) => Promise<Result | null>;
async function request<T>(fields: Record<string, unknown>) {
  const response = await fetch("/api/rag/bug-bots", {
    signal: AbortSignal.timeout(fields.action === "list" ? 9000 : 150000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
    cache: "no-store",
    redirect: "error",
  });
  const value = await response.json().catch(() => null);
  if (!response.ok || !value)
    throw new Error(
      value?.error ?? "Connect to an Orbit Mac host with permission to manage this project.",
    );
  return value as T;
}
function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <label className="min-w-0 text-xs text-muted-foreground">
      {name}
      {children}
    </label>
  );
}
function Config({
  bot,
  data,
  send,
  close,
}: {
  bot: BugBot | undefined;
  data: BotSnapshot;
  send: Send;
  close: () => void;
}) {
  const [version] = useState(bot?.version);
  const [draft, set] = useState<BotConfig>(() =>
    bot
      ? {
          name: bot.name,
          project: bot.project,
          worker: bot.worker,
          reviewer: bot.reviewer,
          check: bot.check,
          extra: bot.extra,
          label: bot.label,
        }
      : { ...blank, project: data.projects[0]?.id ?? "" },
  );
  const control = (key: keyof BotConfig) => ({
    className: inputClass,
    value: draft[key],
    onChange: (event: { currentTarget: { value: string } }) =>
      set({ ...draft, [key]: event.currentTarget.value }),
  });
  return (
    <form
      className={SETTINGS_CARD + " grid gap-4 p-4"}
      onSubmit={async (event) => {
        event.preventDefault();
        if (await send({ action: "save", bot: bot?.id, version, config: draft })) close();
      }}
    >
      <h2 className="text-base font-semibold">{bot ? "Edit bot" : "New bug-fix bot"}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="Bot name">
          <input {...control("name")} required maxLength={80} />
        </Field>
        <Field name="Project · uses the current local branch as base">
          <select {...control("project")} disabled={!!bot} required>
            <option value="">Choose a project</option>
            {data.projects.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field name="Implementation agent">
          <select {...control("worker")} required>
            <option value="">Choose an agent</option>
            {data.agents.map((a) => (
              <option value={a.id} key={a.id} disabled={a.id === draft.reviewer}>
                {a.name}
              </option>
            ))}
          </select>
        </Field>
        <Field name="Independent reviewer">
          <select {...control("reviewer")} required>
            <option value="">Choose a reviewer</option>
            {data.agents
              .filter((a) => a.review && a.id !== draft.worker)
              .map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
        </Field>
        <Field name="Reproduction command">
          <input {...control("check")} required placeholder="npm test" maxLength={400} />
        </Field>
        <Field name="Additional check after the fix (optional)">
          <input {...control("extra")} placeholder="npm run typecheck" maxLength={400} />
        </Field>
        <Field name="GitHub label for optional intake">
          <input {...control("label")} placeholder="orbit-bug" maxLength={80} />
        </Field>
      </div>
      <p className={muted}>
        Use a focused check that fails on the reported bug. Reviewers need a separate profile
        without browser or folder grants. Saving sets intake to manual. Nothing runs until you
        approve a report.
      </p>
      <div className="flex gap-2">
        <Button size="orbit" type="submit">
          Save bot
        </Button>
        <Button type="button" size="orbit" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
function Intake({ bot, send }: { bot: BugBot; send: Send }) {
  const [remote, toggle] = useState(!!bot.repo);
  return (
    <form
      className={SETTINGS_CARD + " grid gap-3 p-4"}
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const result = await send({
          action: "intake",
          ...(remote
            ? { issue: Number(data.get("issue")) }
            : { title: data.get("title"), body: data.get("body") }),
        });
        if (result) form.reset();
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto text-sm font-medium">Add report</h3>
        {bot.repo && (
          <button type="button" className={action} onClick={() => toggle(!remote)}>
            {remote ? "Write a local report" : "Import from GitHub"}
          </button>
        )}
      </div>
      {remote ? (
        <Field name={"GitHub issue number · " + bot.repo}>
          <input className={inputClass} type="number" min={1} name="issue" required />
        </Field>
      ) : (
        <>
          <Field name="Title">
            <input name="title" className={inputClass} required maxLength={250} />
          </Field>
          <Field name="Observed behavior">
            <textarea
              name="body"
              className={inputClass + " h-auto min-h-16 py-2"}
              required
              maxLength={6000}
            />
          </Field>
        </>
      )}
      <div>
        <Button size="orbit" variant="outline" type="submit">
          <Plus />
          Add to triage
        </Button>
      </div>
    </form>
  );
}
const status: Record<BugCase["status"], string> = {
  intake: "Triage",
  queued: "Queued",
  running: "Running",
  reproduced: "Confirm failure",
  blocked: "Blocked",
  ready: "Reviewed",
  publishing: "Publishing",
  watching: "PR linked",
  closed: "Closed",
};
function Report({
  run: r,
  bot,
  send,
  data,
}: {
  run: BugCase;
  bot: BugBot;
  send: Send;
  data: BotSnapshot;
}) {
  const env = usePrimaryEnvironmentId();
  const [expected, setExpected] = useState("");
  const [preview, setPreview] = useState<(Result & { revision: number }) | null>(null);
  const issue = r.issue;
  const act = (action: string, more: Record<string, unknown> = {}) =>
    send({ action, id: r.id, revision: r.version, ...more });
  const pending = r.status === "running" || r.status === "publishing";
  const active = r.status !== "closed";
  return (
    <div className="grid min-w-0 gap-3 border-t border-border/50 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {issue.link && (
          <a className="underline" href={issue.link} target="_blank" rel="noreferrer">
            Issue #{issue.number}
          </a>
        )}
        <time>{new Date(r.created).toLocaleString()}</time>
        {r.branch && <code className="break-all">{r.branch}</code>}
        {active && !pending && (
          <button type="button" className={action + " ml-auto"} onClick={() => void act("close")}>
            Close run
          </button>
        )}
      </div>
      <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{issue.body}</p>
      {r.expectation && (
        <p>
          <strong>Expected</strong> {r.expectation}
        </p>
      )}
      {r.path && <code className="break-all text-xs text-muted-foreground">{r.path}</code>}
      {r.attempts.map((a) => (
        <details className="min-w-0 rounded-lg border border-border/60 p-2.5" key={a.id}>
          <summary className="cursor-pointer text-xs">
            <span className="font-semibold capitalize">{a.step}</span> ·{" "}
            {data.agents.find((x) => x.id === a.agent)?.name ?? a.agent} ·{" "}
            {a.problem ? "Stopped" : a.ended ? "Finished" : "Working"} {a.sha?.slice(0, 10)}
          </summary>
          {a.thread && env && (
            <Link
              className="my-2 block text-xs underline"
              to="/$environmentId/$threadId"
              params={{ environmentId: env, threadId: ThreadId.make(a.thread) }}
            >
              Open agent chat
            </Link>
          )}
          {a.sha && <code className="block break-all text-xs">{a.sha}</code>}
          {a.checks?.map((c) => (
            <div key={c.command} className="mt-2 grid gap-1 text-xs">
              <code className="break-all">{c.command}</code>
              <span>
                {c.result} · exit {c.exit ?? "unknown"}
              </span>
              {c.output && (
                <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2">{c.output}</pre>
              )}
            </div>
          ))}
          <p className="mt-2 whitespace-pre-wrap break-words text-xs">{a.answer}</p>
          {a.problem && <p className="text-xs">{a.problem}</p>}
        </details>
      ))}
      {pending && r.attempts.at(-1)?.thread && env && (
        <Link
          className="text-xs underline"
          to="/$environmentId/$threadId"
          params={{ environmentId: env, threadId: ThreadId.make(r.attempts.at(-1)!.thread!) }}
        >
          Open current chat
        </Link>
      )}
      <p className={r.status === "blocked" ? "text-xs text-destructive" : muted}>{r.note}</p>
      {r.status === "blocked" && r.next === "review" && !r.pr && !r.reviewed && !bot.paused && (
        <div>
          <Button size="orbit" variant="outline" onClick={() => void act("revise")}>
            Return to implementation
          </Button>
        </div>
      )}
      {r.status === "blocked" && issue.number > 0 && !r.attempts.length && !bot.paused && (
        <button className={action} onClick={() => void act("refresh")}>
          Refresh issue and return to triage
        </button>
      )}
      {r.status === "intake" && (
        <Field name="Expected behavior and acceptance criteria">
          <textarea
            className={inputClass + " h-auto min-h-16 py-2"}
            maxLength={2000}
            value={expected}
            onChange={(e) => setExpected(e.target.value)}
          />
        </Field>
      )}
      {r.pr && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a className="underline" href={r.pr.url} target="_blank" rel="noreferrer">
            PR #{r.pr.number} · {r.pr.state}
          </a>
          <span>
            {r.pr.checks} · {r.pr.head.slice(0, 10)}
          </span>
          <button
            type="button"
            className={action}
            disabled={bot.paused}
            onClick={() => void act("watch")}
          >
            Refresh checks
          </button>
          {r.pr.state === "merged" && (
            <button
              type="button"
              aria-pressed={r.regression}
              className={action}
              onClick={() => void act("regression")}
            >
              {r.regression ? "Clear regression" : "Record regression"}
            </button>
          )}
        </div>
      )}
      {!bot.paused && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {r.status === "intake" && (
            <>
              <Button
                size="orbit"
                disabled={!!issue.owner || !expected.trim()}
                onClick={() => void act("start", { expectation: expected })}
              >
                <Play />
                Reproduce in worktree
              </Button>
              {issue.number > 0 && (
                <button type="button" className={action} onClick={() => void act("refresh")}>
                  Refresh issue
                </button>
              )}
              <p className={muted}>Starts a real agent using project access and provider tokens.</p>
            </>
          )}
          {r.status === "reproduced" && (
            <Button size="orbit" onClick={() => void act("fix")}>
              <Check />
              Confirm failure and authorize fix + review
            </Button>
          )}
          {r.status === "blocked" && !r.pr && (
            <Button size="orbit" variant="outline" onClick={() => void act("retry")}>
              {r.reviewed ? "Review publication again" : "Retry " + r.next}
            </Button>
          )}
          {r.status === "ready" && (
            <Button
              size="orbit"
              variant="outline"
              onClick={async () => {
                const result = await act("preview");
                setPreview(result ? { ...result, revision: r.version } : null);
              }}
            >
              Review local diff
            </Button>
          )}
        </div>
      )}
      {r.status === "ready" &&
        !bot.paused &&
        preview?.diff &&
        preview.revision === r.version &&
        preview.sha === r.reviewed && (
          <>
            <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 text-xs">
              {preview.diff}
            </pre>
            {bot.repo && (
              <>
                <p className="break-all text-xs">
                  Publish commit {r.reviewed} to {bot.repo} on {r.branch}, targeting {bot.base}. The
                  commit, including author and message, and the check summary will be shared. Orbit
                  will monitor this PR every five minutes.
                </p>
                <div>
                  <Button size="orbit" onClick={() => void act("publish", { sha: preview.sha })}>
                    <GitPullRequest />
                    Push branch and open draft PR
                  </Button>
                </div>
              </>
            )}
          </>
        )}
    </div>
  );
}

export function BugBots({ search }: { search: string }) {
  const [data, update] = useState<BotSnapshot>();
  const [current, select] = useState("");
  const [picked, pick] = useState("");
  const [editor, edit] = useState<"edit" | "new" | null>(null);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [connection, offline] = useState("");
  const [notice, inform] = useState("");
  const ticket = useRef(0);
  const load = useCallback(async () => {
    const n = ++ticket.current;
    try {
      const snapshot = await request<BotSnapshot>({ action: "list" });
      if (n === ticket.current) {
        update(snapshot);
        offline("");
      }
    } catch (e) {
      if (n === ticket.current) offline(String(e));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 10000);
    return () => {
      clearInterval(timer);
      ticket.current++;
    };
  }, [load]);
  const send: Send = async (fields) => {
    lock(true);
    fail("");
    inform("");
    let result: Result | null = null;
    try {
      result = await request<Result>(fields);
      if (result.bot) select(result.bot);
      if (result.id) pick(result.id);
      if (result.message) inform(result.message);
    } catch (e) {
      fail(String(e));
    }
    await load();
    lock(false);
    return result;
  };
  const bot = data?.bots.find((b) => b.id === current) ?? data?.bots[0];
  const bound: Send = (fields) => send({ bot: bot?.id, version: bot?.version, ...fields });
  const rows = data?.cases.filter((r) => r.bot === bot?.id) ?? [];
  const stats = botStats(rows);
  const visible = rows.filter((r) =>
    [r.issue.title, r.issue.number ? "#" + r.issue.number : "", status[r.status], r.note]
      .join(" ")
      .toLowerCase()
      .includes(search.toLowerCase().trim()),
  );
  const name = (id: string) => data?.agents.find((a) => a.id === id)?.name ?? "Unavailable";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <fieldset disabled={busy} className="mx-auto grid w-full min-w-0 max-w-4xl gap-4 px-5 py-4">
        <header className="flex flex-wrap items-center gap-2">
          <Bot className="size-5 text-primary" />
          <h1 className="mr-auto text-lg font-semibold">Bots</h1>
          <Button
            variant="ghost"
            size="orbit"
            aria-label="Refresh bots"
            onClick={() => {
              fail("");
              void load();
            }}
          >
            <RefreshCw />
          </Button>
          {data && !editor && (
            <Button size="orbit" onClick={() => edit("new")}>
              <Plus />
              New bot
            </Button>
          )}
        </header>
        <ProjectBots search={search} />
        {connection && (
          <p role="alert" className="break-words text-sm">
            {connection}
          </p>
        )}
        {error && (
          <p role="alert" className="break-words text-sm">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className={muted}>
            {notice}
          </p>
        )}
        {!data && !error && !connection && <p className={muted}>Loading bots…</p>}
        {data && editor ? (
          <Config
            key={editor + current}
            bot={editor === "edit" ? bot : undefined}
            data={data}
            send={send}
            close={() => edit(null)}
          />
        ) : data && bot ? (
          <>
            <section className={SETTINGS_CARD + " grid min-w-0 gap-3 p-4"}>
              <div className="flex flex-wrap items-center gap-3">
                <select
                  aria-label="Current bot"
                  className="mr-auto h-8 max-w-full truncate rounded-lg bg-transparent text-base font-semibold"
                  value={bot.id}
                  onChange={(e) => {
                    select(e.target.value);
                    pick("");
                    inform("");
                    fail("");
                  }}
                >
                  {data.bots.map((b) => (
                    <option value={b.id} key={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <button className={action} onClick={() => edit("edit")}>
                  Edit bot
                </button>
                <Button
                  size="orbit"
                  variant="outline"
                  onClick={() => void bound({ action: bot.paused ? "resume" : "pause" })}
                >
                  {bot.paused ? (
                    <>
                      <Play />
                      Resume
                    </>
                  ) : (
                    <>
                      <CirclePause />
                      Pause
                    </>
                  )}
                </Button>
              </div>
              <div className="grid min-w-0 gap-1">
                <p className="break-all text-sm">
                  {bot.repo || bot.root} · {bot.base}
                </p>
                <p className={muted}>
                  {name(bot.worker)} implements · {name(bot.reviewer)} reviews
                </p>
                <code className="break-all text-xs">
                  {[bot.check, bot.extra].filter(Boolean).join(" · ")}
                </code>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">
                  {bot.paused
                    ? "Paused · current work may finish"
                    : bot.automatic
                      ? "Scanning every 10 min"
                      : "Manual intake"}
                </span>
                {bot.repo && bot.label && (
                  <>
                    <span className="break-all text-muted-foreground">
                      {bot.label} · {bot.scanned ? bot.notice : "New issues go to triage"}
                    </span>
                    <button
                      className={action + " ml-auto"}
                      disabled={bot.paused}
                      onClick={() => void bound({ action: "scan" })}
                    >
                      Scan now
                    </button>
                    <button
                      className={action}
                      disabled={bot.paused}
                      onClick={() => void bound({ action: bot.automatic ? "disable" : "enable" })}
                    >
                      {bot.automatic ? "Stop scanning" : "Enable 10-min scan"}
                    </button>
                  </>
                )}
              </div>
              <dl className="grid grid-cols-3 gap-3 border-t border-border/60 pt-3 lg:grid-cols-6">
                {Object.entries({
                  Attempted: stats.attempted,
                  "Repro failures": stats.unreproduced,
                  Reviewed: stats.reviewed,
                  "Median to review":
                    stats.median === null ? "—" : Math.ceil(stats.median / 60000) + " min",
                  Interventions: stats.interventions,
                  Regressions: stats.regressions,
                }).map(([label, value]) => (
                  <div key={label}>
                    <dt className={muted}>{label}</dt>
                    <dd className="text-base font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
            {!bot.paused && <Intake key={bot.id} bot={bot} send={bound} />}
            <h2 className="text-sm font-medium">Reports · {visible.length}</h2>
            {!visible.length && (
              <p className={muted}>
                {rows.length
                  ? "No matching reports."
                  : "Add a report to begin triage. You decide when work starts."}
              </p>
            )}
            {visible.map((r) => (
              <section className={SETTINGS_CARD + " min-w-0"} key={r.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 p-4 text-left text-sm"
                  aria-expanded={picked === r.id}
                  onClick={() => pick(picked === r.id ? "" : r.id)}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {r.issue.number ? "#" + r.issue.number + " · " : ""}
                    {r.issue.title}
                  </span>
                  <span className="text-xs font-medium text-primary">{status[r.status]}</span>
                </button>
                {picked === r.id && (
                  <Report key={r.id} run={r} bot={bot} send={bound} data={data} />
                )}
              </section>
            ))}
          </>
        ) : data ? (
          <section className={SETTINGS_CARD + " grid gap-2 p-5"}>
            <h2 className="font-medium">Turn a bug report into a reviewed fix</h2>
            <p className="max-w-xl text-sm text-muted-foreground">
              Choose a project, an implementation agent and a separate reviewer. Each fix stays in
              an isolated worktree until you decide to share it.
            </p>
          </section>
        ) : null}
      </fieldset>
    </div>
  );
}
