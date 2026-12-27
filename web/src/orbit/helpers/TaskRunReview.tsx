import {MacDisclosure} from "../ui/MacDisclosure";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { VoiceConfirmation } from "../voice/confirmation";
import { useEffect } from "react";
import { scopeProjectRef, scopeThreadRef } from "@orbit/client-runtime/environment";
import type { EnvironmentId, TaskRun } from "@orbit/contracts";
import { recordedRunChecks, runEvidence, taskEvidenceItems } from "@orbit/shared/runEvidence";
import * as DateTime from "effect/DateTime";
import { Link } from "@tanstack/react-router";
import { BookOpenIcon, CheckIcon, GitBranchIcon, MessageSquarePlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { randomUUID } from "~/lib/utils";

import { Button } from "../../components/ui/button";
import { useProject, useThreadCheckpointSummaries, useThreadShell, useThreadStatus, useThreadVisibleTurnItems } from "../../state/entities";
import { useCheckpointDiff } from "../../state/queries";
import { Section, StatusDot } from "../ui";
import { Field, TextArea } from "./controls";
import { RunSkills } from "../knowledge/RunSkills";
import { RunSkillDraft } from "../knowledge/RunSkillDraft";
import { changedFiles } from "./TaskRunChanges";
import { TaskRunPublish } from "../chat/TaskRunPublish";

const PREVIEW_LIMIT = 24_000;

export function TaskRunReview({ environmentId, run, runs, failed, taskTitle, sourceOnly = false, inChat = false, interrupted = false, canPublish = false, history, onApprove, onRequestChanges }: {
  readonly environmentId: EnvironmentId;
  readonly run: TaskRun;
  readonly runs: ReadonlyArray<TaskRun>;
  readonly failed: boolean;
  readonly taskTitle: string;
  readonly sourceOnly?: boolean;
  readonly inChat?: boolean;
  readonly interrupted?: boolean;
  readonly canPublish?: boolean;
  readonly history?: TaskRun["history"];
  readonly onApprove?: (() => void | Promise<void>) | undefined;
  readonly onRequestChanges?: ((feedback: string, checkout: string, branch: string | null, requestId: string) => Promise<void>) | undefined;
}) {
  const ref = scopeThreadRef(environmentId, run.threadId);
  const status = useThreadStatus(ref);
  const shell = useThreadShell(ref);
  const project = useProject(scopeProjectRef(environmentId, run.projectId));
  const entries = useThreadVisibleTurnItems(ref);
  const checkpoints = useThreadCheckpointSummaries(ref);
  const [draftingSkill, setDraftingSkill] = useState(false);
  const [approving, setApproving] = useState(false);
  const [requesting, setRequesting] = useState<{ readonly checkout: string; readonly branch: string | null } | null>(null);
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const request = useRef<{ readonly id: string; readonly feedback: string } | null>(null);
  const feedbackId = useId();
  const historicalChatReview = sourceOnly && inChat;
  const items = historicalChatReview || history ? entries.filter(({ item }) => item.runId !== null && history?.runtimeIds.includes(item.runId))
    : taskEvidenceItems(entries, run, runs);
  const checks = recordedRunChecks(items);
  const startedAt = Date.parse(run.startedAt);
  const latestRequested = shell?.source.latestRunRequestedAt;
  const revisionObserved = !run.revisesRunId || (latestRequested != null && DateTime.toEpochMillis(latestRequested) >= startedAt);
  const evidence = !sourceOnly && !interrupted && status === "live" && revisionObserved ? runEvidence(failed ? "failed" : "done", items, {required:run.skillContext?.requiredChecks}) : null;
  const verifiedCommand = evidence?.verifiedCommand;
  const report = items.findLast(({ item, visibility }) =>
    visibility === "local" && item.type === "assistant_message" && !item.streaming && item.phase !== "commentary"
  )?.item;
  const otherStarts = runs.filter((other) => other.threadId === run.threadId && other.id !== run.id).map((other) => Date.parse(other.startedAt));
  const nextStart = Math.min(...otherStarts.filter((at) => at > startedAt));
  const inRun = otherStarts.includes(startedAt) ? [] : checkpoints.filter((checkpoint) => {
    if (historicalChatReview || history) return history?.runtimeIds.includes(checkpoint.runId) === true;
    const captured = Date.parse(checkpoint.completedAt);
    return captured >= startedAt && captured < nextStart;
  }).sort((a, b) => a.checkpointTurnCount - b.checkpointTurnCount);
  const first = inRun[0];
  const last = inRun.at(-1);
  const files = changedFiles(inRun);
  const canReadDiff = first !== undefined && last !== undefined && inRun.every((checkpoint) => checkpoint.status === "ready");
  const diff = useCheckpointDiff({
    environmentId,
    threadId: run.threadId,
    fromTurnCount: canReadDiff ? Math.max(0, first.checkpointTurnCount - 1) : null,
    toTurnCount: canReadDiff ? last.checkpointTurnCount : null,
    ignoreWhitespace: false,
    cacheScope: `board-run:${run.id}`,
  });
  const checkout = historicalChatReview ? history?.checkout : shell?.projectId === run.projectId ? shell.worktreePath ?? project?.workspaceRoot : null;
  const branch = historicalChatReview ? history?.branch : shell?.branch;
  const patch = diff.data?.diff;
  const waitingForPatch = canReadDiff && diff.data === null && !diff.error;

  const [confirmation] = useState(() => new VoiceConfirmation());
  const approvalLock = useRef(false);
  const canApprove = Boolean(onApprove && !evidence?.blocked && checkout && status === "live" && revisionObserved && !waitingForPatch && !approving && !requesting);
  const version = JSON.stringify([environmentId, run.id, run.taskId, run.projectId, run.threadId, taskTitle, checkout, branch,
    shell?.source.latestRunId, last?.checkpointTurnCount, checks, canApprove]);
  useVoiceTarget(version);
  useEffect(() => () => confirmation.cancel(), [confirmation, version, patch]);
  const approve = async () => {
    if (!canApprove || !onApprove || approvalLock.current) return "Approval unavailable.";
    confirmation.cancel();
    approvalLock.current = true;
    setApproving(true);
    return Promise.resolve().then(onApprove).then(
      () => "Approval requested. Check the task status.",
      () => "Approval could not be confirmed. Review the task.",
    ).finally(() => {
      approvalLock.current = false;
      setApproving(false);
    });
  };
  const passed = checks.filter(check => check.passed).length;
  const failedCount = checks.filter(c=>!c.passed && !c.inconclusive).length;
  const checkSummary = evidence?.blocked ? evidence.detail : checks.length ? passed + " checks passed, " + failedCount + " failed." : "No recorded checks.";
  useVoiceActions([
    { phrases: ["read the evidence", "read checks", "what passed"], run: () =>
      status === "live" ? taskTitle + ". " + checkSummary : "Evidence is unavailable." },
    { phrases: ["read the last check", "read last check"], run: () => {
      const check = checks.at(-1);
      return status !== "live" ? "Evidence unavailable." : check ? check.command + (check.inconclusive ? " "+check.inconclusive : check.passed ? " passed." : " failed.") : checkSummary;
    } },
    { phrases: ["show the failed command", "read failed command"], run: () =>
      status === "live" ? checks.findLast(check => !check.passed && !check.inconclusive)?.command ?? checkSummary : "Evidence unavailable." },
    ...(canApprove ? [
      { phrases: ["approve this work", "mark this task done", "approve work"], run: () => {
        confirmation.request(version);
        return "Mark " + taskTitle + " done in " + (project?.title ?? "the current project") + ". " +
          checkSummary + " Nothing will be published. Say confirm mark done within thirty seconds or cancel approval.";
      } },
      { phrases: ["confirm mark done"], run: () =>
        confirmation.consume(version) ? approve() : "Review the latest work and say approve this work first." },
      { phrases: ["cancel approval"], run: () => { confirmation.cancel(); return "Approval canceled."; } },
    ] : []),
  ]);

  const sendingLock = useRef(false);
  const targetMatches = requesting && requesting.checkout === checkout && requesting.branch === (shell?.branch ?? null);
  const send = async () => {
    const text = feedback.trim();
    if (!onRequestChanges || !requesting || !text || sending || sendingLock.current ||
        !targetMatches || !revisionObserved || status !== "live") return false;
    sendingLock.current = true;
    confirmation.cancel();
    if (request.current?.feedback !== text) request.current = { id: randomUUID(), feedback: text };
    const requestId = request.current.id;
    setSending(true);
    setSendError(null);
    return (async () => {
      await onRequestChanges(text, requesting.checkout, requesting.branch, requestId);
      setRequesting(null);
      setFeedback("");
      return true;
    })().catch((error: unknown) => {
      setSendError(error instanceof Error ? error.message : "Could not send feedback. Try again.");
      return false;
    }).finally(() => {
      sendingLock.current = false;
      setSending(false);
    });
  };

  const beginRevision = () => {
    if (!checkout || !shell || !onRequestChanges || status !== "live" || !revisionObserved || approving || requesting)
      return "Revision unavailable.";
    setRequesting({ checkout, branch: shell.branch ?? null });
    return "Request changes to " + taskTitle + ". Say draft feedback followed by your feedback.";
  };
  const revisionKey = JSON.stringify(["feedback", version, requesting, feedback]);
  useEffect(() => () => confirmation.cancel(), [confirmation, revisionKey]);
  useVoiceActions(!onRequestChanges || sending ? [] : !requesting ? [
    { phrases: ["request changes", "request a revision"], run: beginRevision },
  ] : [
    { phrases: ["draft feedback"], prefix: "draft feedback", run: value => {
      if (!value.trim() || value.length > 8000 || feedback) return "Review the current feedback first.";
      setFeedback(value);
      return "Draft for " + taskTitle + ". " + value;
    } },
    { phrases: ["send feedback"], run: () => {
      if (!targetMatches || !feedback.trim() || status !== "live" || !revisionObserved) return "Review the run and feedback first.";
      confirmation.request(revisionKey);
      return "Ask the same agent to revise " + taskTitle + " on " + (requesting.branch ?? "this checkout") +
        ". " + feedback + ". Say confirm feedback or cancel feedback.";
    } },
    { phrases: ["confirm feedback"], run: async () => {
      if (!confirmation.consume(revisionKey)) return "Say send feedback to review the current draft.";
      return await send() ? "Revision requested." : "Revision unconfirmed. Check the run.";
    } },
    { phrases: ["cancel feedback"], run: () => {
      confirmation.cancel();
      setRequesting(null);
      return "Feedback kept as a draft.";
    } },
  ]);
  return (
    <Section title={sourceOnly ? "Source run" : run.recovered ? "Review resumed run" : run.revisesRunId ? "Review revision" : "Review run"}>
      <div className="space-y-3 rounded-lg border border-border bg-background/70 p-3 text-[length:var(--orbit-text-body)]" data-testid="task-run-review" data-task-run-id={run.id}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 font-medium"><GitBranchIcon aria-hidden className="size-4" />{project?.title ?? "Project checkout"}{branch ? ` · ${branch}` : ""}</p>
            <p className="break-all font-mono text-[length:var(--orbit-text-caption)] text-muted-foreground" aria-label="Run checkout">{checkout ?? "Checkout unavailable"}</p>
          </div>
          {!inChat && <Link to="/$environmentId/$threadId" params={{ environmentId, threadId: run.threadId }} search={{ run: run.id }} className="text-[length:var(--orbit-text-caption)] underline underline-offset-4">Open run chat</Link>}
        </div>
        <RunSkills context={run.skillContext} />
        <div className="space-y-1.5 border-t border-border pt-2">
          <h4 className="text-[length:var(--orbit-text-body)] font-semibold">{run.revisesRunId && !run.recovered ? "Revision test and check results" : "Test and check results"}</h4>
          {evidence && <><StatusDot tone={evidence.tone} label={evidence.label} /><p className="text-[length:var(--orbit-text-caption)] text-muted-foreground">{evidence.detail}</p></>}
          {checks.length > 0 ? (
            <ul className="space-y-1" aria-label="Recorded checks">
              {checks.map((check) => <li key={check.position} className="flex flex-wrap items-center gap-2 text-[length:var(--orbit-text-caption)]"><code className="break-all">{check.command}</code><StatusDot tone={check.inconclusive ? "warn" : check.passed ? "success" : "danger"} label={check.inconclusive ?? (check.passed ? "Passed" : "Failed")} /><span className="text-muted-foreground">Exit {check.exitCode}</span></li>)}
            </ul>
          ) : <p className="text-[length:var(--orbit-text-caption)] text-muted-foreground">{status === "live" && revisionObserved ? "No check command was recorded." : "Check history is unavailable or still loading."}</p>}
        </div>
        <MacDisclosure label={"Changed files and diff · "+files.length}>
        <div className="space-y-1.5 border-t border-border pt-2">
          <h4 className="text-[length:var(--orbit-text-body)] font-semibold">{run.recovered ? "Resume diff" : run.revisesRunId ? "Revision diff" : "Run diff"}</h4>
          {files.length > 0 && (
            <ul className="space-y-0.5 font-mono text-[length:var(--orbit-text-caption)]" aria-label="Changed files">
              {files.map((file) => <li key={file.path} className="flex flex-wrap justify-between gap-x-3"><span className="break-all">{file.path}</span><span>+{file.additions} −{file.deletions}</span></li>)}
            </ul>
          )}
          {patch?.trim() ? (
            <>
              <pre aria-label="Recorded run diff" className="max-h-64 overflow-y-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-[length:var(--orbit-text-caption)] whitespace-pre-wrap [overflow-wrap:anywhere]" tabIndex={0}>{patch.slice(0, PREVIEW_LIMIT).split("\n").map((line, index) => (
                <span key={index} className={
                  line.startsWith("+") && !line.startsWith("+++")
                    ? "text-emerald-700 dark:text-emerald-300"
                    : line.startsWith("-") && !line.startsWith("---")
                      ? "text-rose-700 dark:text-rose-300"
                      : undefined
                }>{line}{"\n"}</span>
              ))}</pre>
              {patch.length > PREVIEW_LIMIT && <p className="text-[length:var(--orbit-text-caption)] text-muted-foreground">{inChat ? "Preview shortened. Open Changes for the full diff." : "Preview shortened. Open the run chat for the full diff."}</p>}
            </>
          ) : <p className="text-[length:var(--orbit-text-caption)] text-muted-foreground" role="status">{waitingForPatch ? "Loading the recorded diff…" : patch === "" ? "No file changes in the recorded checkpoints." : diff.error ? (inChat ? "Could not read the recorded diff. Open Changes to inspect the checkout." : "Could not read the recorded diff. Open the run chat to inspect its changes.") : "No checkpoint diff is available for this run."}</p>}
        </div>
        </MacDisclosure>
        {requesting ? (
          <form className="space-y-2 border-t border-border pt-3" onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}>
            <Field label="What should change?" htmlFor={feedbackId} hint="Feedback goes to the same agent in this checkout.">
              <TextArea id={feedbackId} autoFocus value={feedback} maxLength={8_000} rows={3}
                disabled={sending} onChange={(event) => setFeedback(event.target.value)} />
            </Field>
            {sendError && <p role="alert" className="text-[length:var(--orbit-text-caption)] text-destructive">{sendError}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="orbit" type="submit" disabled={!feedback.trim() || !targetMatches || status !== "live" || !revisionObserved || sending}>
                {sending ? "Sending…" : "Send feedback"}
              </Button>
              <Button size="orbit" type="button" variant="ghost" disabled={sending} onClick={() => setRequesting(null)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {onApprove && (
              <Button size="orbit" variant="default" disabled={!canApprove} onClick={() => void approve()}>
                <CheckIcon aria-hidden /> Approve work · Mark done
              </Button>
            )}
            {verifiedCommand && (
              <Button size="orbit" variant="outline" onClick={() => setDraftingSkill(true)}>
                <BookOpenIcon aria-hidden /> Draft skill from run
              </Button>
            )}
            {onRequestChanges && (
              <Button size="orbit" variant="outline" disabled={!checkout || status !== "live" || !revisionObserved || approving} onClick={() => {
                beginRevision();
              }}>
                <MessageSquarePlusIcon aria-hidden /> Request changes
              </Button>
            )}
          </div>
        )}
        {canPublish && <TaskRunPublish environmentId={environmentId} runId={run.id} title={taskTitle} checks={checks} />}
        {draftingSkill && verifiedCommand && (
          <RunSkillDraft
            source={{
              environmentId, threadId: run.threadId, taskId: run.taskId, taskRunId: run.id,
              title: Array.from(taskTitle.replace(/\s+/g, " ").trim()).slice(0, 200).join(""),
            }}
            check={verifiedCommand}
            report={report?.type === "assistant_message" ? report.text : undefined}
            files={files.map((file) => file.path)}
            onClose={() => setDraftingSkill(false)}
          />
        )}
      </div>
    </Section>
  );
}
