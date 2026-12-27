import { TrimmedNonEmptyString, type EnvironmentId, type TaskRunId, type TaskRunPublishResult } from "@orbit/contracts";
import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { recordedRunChecks } from "@orbit/shared/runEvidence";
import { GitCommitHorizontalIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ErrorLine } from "../ui";

export function TaskRunPublish({ environmentId, runId, title, checks }: {
  readonly environmentId: EnvironmentId;
  readonly runId: TaskRunId;
  readonly title: string;
  readonly checks: ReturnType<typeof recordedRunChecks>;
}) {
  const [view, setView] = useState<TaskRunPublishResult | null>(null);
  const [message, setMessage] = useState(() => Array.from(title.replace(/\s+/g, " ").trim()).slice(0, 180).join(""));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const confirmationHeading = useRef<HTMLHeadingElement>(null);
  const messageId = useId();
  const publish = useAtomCommand(serverEnvironment.publishTaskRun, { reportFailure: false });
  useEffect(() => {
    if (view?.status === "preview") confirmationHeading.current?.focus();
  }, [view]);

  async function submit(confirm: boolean) {
    if (lock.current) return;
    const preview = view?.status === "preview" ? view : null;
    if (confirm && (!preview || !message.trim())) return;
    lock.current = true;
    setPending(true);
    setError(null);
    await (async () => {
      const response = await publish({
        environmentId,
        input: {
          runId,
          ...(confirm && preview ? { confirmation: {
            token: TrimmedNonEmptyString.make(preview.token),
            message: TrimmedNonEmptyString.make(message.trim()),
          } } : {}),
        },
      });
      if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      setView(response.value);
    })().catch((cause: unknown) => {
      setView(null);
      setError(cause instanceof Error ? cause.message : "Orbit could not publish this run.");
    }).finally(() => {
      setPending(false);
      lock.current = false;
    });
  }

  return (
    <section aria-label="Publish approved changes" className="space-y-3 border-t border-border pt-3">
      <ErrorLine>{error}</ErrorLine>
      {view?.status === "preview" ? (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(true); }}>
          <h4 ref={confirmationHeading} tabIndex={-1} className="font-semibold outline-none">{view.commit ? "Confirm push" : "Confirm commit and push"}</h4>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Branch</dt><dd className="break-all font-mono">{view.branch}</dd>
            <dt className="text-muted-foreground">Checkout</dt><dd className="break-all font-mono">{view.checkout}</dd>
            <dt className="text-muted-foreground">Push to</dt><dd className="break-all font-mono">{view.destination}</dd>
          </dl>
          <div>
            <h5 className="mb-1 text-xs font-medium">Recorded test results</h5>
            {checks.length ? (
              <ul className="space-y-1 text-xs" aria-label="Publish test results">
                {checks.map((check) => <li key={check.position} className="break-words">
                  <code>{check.command}</code> · {check.inconclusive ?? (check.passed ? "Passed" : "Failed")} · Exit {check.exitCode}
                </li>)}
              </ul>
            ) : <p className="text-xs text-muted-foreground">No test result was recorded for this run.</p>}
          </div>
          <div>
            <h5 className="mb-1 text-xs font-medium">Changes to publish</h5>
            <pre aria-label="Diff to publish" tabIndex={0} className="max-h-72 overflow-auto rounded-md border border-border bg-muted/50 p-2 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{view.diff}</pre>
          </div>
          {view.commit ? (
            <p className="text-xs">Local commit <code>{view.commit.slice(0, 12)}</code></p>
          ) : (
            <label htmlFor={messageId} className="block space-y-1 text-xs">
              <span>Commit message</span>
              <input id={messageId} value={message} onChange={(event) => setMessage(event.target.value)}
                maxLength={200} required disabled={pending}
                className="block w-full rounded-md border border-border bg-background px-2.5 py-2 text-sm" />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="orbit" type="submit" disabled={pending || !message.trim()}>
              {pending ? "Publishing…" : view.commit ? "Confirm push" : "Confirm commit and push"}
            </Button>
            <Button size="orbit" type="button" variant="ghost" disabled={pending} onClick={() => setView(null)}>Cancel</Button>
          </div>
        </form>
      ) : view?.status === "pushed" ? (
        <p role="status" className="break-words text-xs">Pushed <code>{view.commit.slice(0, 12)}</code> to <code>{view.destination}</code>.</p>
      ) : (
        <>
          {view?.status === "push_failed" && <ErrorLine>{view.detail}</ErrorLine>}
          <Button size="orbit" variant="outline" disabled={pending} onClick={() => void submit(false)}>
            <GitCommitHorizontalIcon aria-hidden />
            {pending ? "Loading publish preview…" : view?.status === "push_failed" ? "Review and retry push" : "Commit and push…"}
          </Button>
        </>
      )}
    </section>
  );
}
