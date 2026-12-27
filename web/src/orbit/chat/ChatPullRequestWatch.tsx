import {
  AuthOrchestrationOperateScope,
  CHAT_WATCH_CONDITIONS,
  TrimmedNonEmptyString,
  type ChatWatch,
  type ChatWatchCondition,
  type EnvironmentId,
  type ThreadId,
} from "@orbit/contracts";
import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { GitPullRequestIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Modal } from "../helpers/Modal";
import { ErrorLine } from "../ui";

const statuses: Record<ChatWatch["status"], string> = {
  watching: "Watching",
  matched: "Condition met",
  expired: "Deadline reached",
  stopped: "Stopped",
  unavailable: "Watch ended",
};

const dateLabel = (date: string) => new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
}).format(new Date(date));

function defaultDeadline() {
  const date = new Date(Date.now() + 60 * 60_000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const fieldClass = "block w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-2 text-sm";

export function ChatPullRequestWatch({ environmentId, threadId, checkout, branch }: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly checkout: string | null;
  readonly branch: string | null;
}) {
  const query = useEnvironmentQuery(serverEnvironment.chatWatches({ environmentId, input: { threadId } }));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const start = useAtomCommand(serverEnvironment.startChatWatch, { reportFailure: false });
  const stop = useAtomCommand(serverEnvironment.stopChatWatch, { reportFailure: false });
  const conditionId = useId();
  const targetId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<"branch" | "pull_request">("branch");
  const [url, setUrl] = useState("");
  const [condition, setCondition] = useState<ChatWatchCondition>("checks_pass");
  const [deadline, setDeadline] = useState(defaultDeadline);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const watches = query.data?.watches ?? [];
  const latest = watches.find((watch) => watch.status !== "watching") ?? watches[0];
  const activeCount = watches.filter((watch) => watch.status === "watching").length;

  async function change(watch?: ChatWatch) {
    if (lock.current) return;
    if (!watch && (!checkout || (target === "pull_request" && !url.trim()) || !deadline)) return;
    lock.current = true;
    setPending(true);
    setError(null);
    await (async () => {
      const response = watch
        ? await stop({ environmentId, input: { threadId, id: TrimmedNonEmptyString.make(watch.id) } })
        : await start({
            environmentId,
            input: {
              threadId,
              ...(target === "pull_request" ? { url: TrimmedNonEmptyString.make(url.trim()) } : {}),
              condition,
              deadline: new Date(deadline).toISOString(),
              checkout: TrimmedNonEmptyString.make(checkout ?? ""),
              branch,
            },
          });
      if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      query.refresh();
      if (!watch) setOpen(false);
    })().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Orbit could not update this watch.");
    }).finally(() => {
      setPending(false);
      lock.current = false;
    });
  }

  if (!latest && (!canOperate || !checkout)) return null;

  return (
    <section aria-label="Chat CI and pull request watches"
      className="flex shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1 border-b border-border/60 px-3 py-1">
      {latest && (
        <p role="status" className="mr-auto min-w-0 break-words text-xs">
          <strong>{statuses[latest.status]}</strong>
          {" · "}{latest.result ?? CHAT_WATCH_CONDITIONS[latest.condition]}
          {" · "}<span className="text-muted-foreground">{latest.branch}{latest.commit && <> · {latest.commit.slice(0, 8)}</>}</span>
        </p>
      )}
      <Button ref={trigger} variant="ghost" size="orbit" onClick={() => {
        if (!url && latest?.kind !== "branch" && latest) setUrl(latest.url);
        if (!(Date.parse(deadline) > Date.now())) setDeadline(defaultDeadline());
        setError(null);
        setOpen(true);
      }}>
        <GitPullRequestIcon aria-hidden />
        {watches.length ? "CI and PR watches" : "Watch CI or pull request"}
        {activeCount > 0 && <span className="text-muted-foreground" aria-label={`${activeCount} active`}>{activeCount}</span>}
      </Button>
      {open && (
        <Modal variant="drawer" title="CI and pull request watches" finalFocus={trigger} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            <ErrorLine>{error}</ErrorLine>
            {canOperate && checkout && (
              <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void change(); }}>
                <p className="break-words text-xs text-muted-foreground">Watching from {branch ? <strong>{branch}</strong> : "the current Git branch"} in this chat. Orbit checks about once a minute.</p>
                <div className="space-y-1 text-xs">
                  <label htmlFor={targetId}>Watch target</label>
                  <select id={targetId} className={`${fieldClass} min-h-8`} value={target} onChange={(event) => {
                    const next = event.target.value === "branch" ? "branch" : "pull_request";
                    setTarget(next);
                    if (next === "branch" && (condition === "merged" || condition === "closed")) setCondition("checks_pass");
                  }}>
                    <option value="branch">Current branch CI</option>
                    <option value="pull_request">Pull request</option>
                  </select>
                </div>
                {target === "branch" ? (
                  <p className="text-xs text-muted-foreground">Orbit watches the published tip of the branch on your GitHub remote.</p>
                ) : (
                  <label className="block space-y-1 text-xs">
                    <span>Pull request URL</span>
                    <input className={fieldClass} type="url" required maxLength={1000} value={url}
                      placeholder="https://github.com/owner/repository/pull/123"
                      onChange={(event) => setUrl(event.target.value)} />
                  </label>
                )}
                <div className="space-y-1 text-xs">
                  <label htmlFor={conditionId}>Condition</label>
                  <select id={conditionId} className={`${fieldClass} min-h-8`} value={condition} onChange={(event) => setCondition(event.target.value as ChatWatchCondition)}>
                    {Object.entries(CHAT_WATCH_CONDITIONS).filter(([value]) => target === "pull_request" || value.startsWith("checks_")).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </div>
                <label className="block space-y-1 text-xs">
                  <span>Deadline (local time)</span>
                  <input className={fieldClass} required type="datetime-local" value={deadline} onChange={(event) => setDeadline(event.target.value)} />
                </label>
                <Button size="orbit" type="submit" disabled={pending || (target === "pull_request" && !url.trim()) || !deadline}>Start watch</Button>
              </form>
            )}
            {watches.length > 0 && (
              <ul aria-label="Watches for this chat" className="space-y-2">
                {watches.map((watch) => (
                  <li key={watch.id} className="space-y-1.5 rounded-md border border-border bg-muted/35 p-3 text-xs [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{statuses[watch.status]} · {CHAT_WATCH_CONDITIONS[watch.condition]}</strong>
                      {watch.status === "watching" && canOperate && (
                        <Button variant="outline" size="orbit" disabled={pending} onClick={() => void change(watch)}>Stop watch</Button>
                      )}
                    </div>
                    <a className="underline underline-offset-2" href={watch.url} target="_blank" rel="noreferrer">{watch.kind === "branch" ? watch.remoteBranch : watch.url}</a>
                    {watch.commit && <p>Checked commit <code>{watch.commit.slice(0, 12)}</code></p>}
                    <p className="text-muted-foreground">Deadline {dateLabel(watch.deadline)} · {watch.branch}</p>
                    <p className="text-muted-foreground">{watch.checkout}</p>
                    {watch.result && <p>{watch.result}</p>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}
