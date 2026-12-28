import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import { ProjectId, TaskRunId, ThreadId, TrimmedNonEmptyString } from "@orbit/contracts";
import type { BotAttempt, BugCase } from "@orbit/shared/bugBot";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { ACTIVE_STATUSES } from "../taskRuns/TaskRunService.ts";
import { inputRevision } from "../workspace/verification.ts";
import { botPrompt, conclude, evidence } from "./BotEvidence.ts";
import {
  assertRoot,
  checkOwnership,
  createCheckout,
  explain,
  findDraft,
  inspect,
  monitor,
  requireBot,
  scanIssues,
} from "./BotGit.ts";
import {
  botList,
  cases,
  initBots,
  intake,
  projects,
  saveBot,
  saveCase,
  type SavedBot,
} from "./BotStore.ts";
import { eligible, memberKey, roster, type DB } from "./OperationStore.ts";
import type { WorkflowRunnerDeps } from "./SidecarWorkflowRunner.ts";
import { workflowRuns } from "./WorkflowChecks.ts";

export const attemptIO = <T>(work: () => Promise<T>) =>
  Effect.tryPromise({ try: work, catch: (cause) => ({ _tag: "BotIO" as const, cause }) });
export async function prepareStep(bot: SavedBot, run: BugCase) {
  await assertRoot(bot);
  const members = roster();
  const worker = members.find((a) => a.id === bot.worker);
  const reviewer = members.find((a) => a.id === bot.reviewer);
  requireBot(
    worker &&
      reviewer &&
      worker.id !== reviewer.id &&
      eligible(worker, true) &&
      eligible(reviewer, false) &&
      memberKey(worker) === bot.workerKey &&
      memberKey(reviewer) === bot.reviewerKey,
    "Agent access, role or availability changed. Restore both profiles or close this run before editing the bot.",
  );
  if (run.next !== "review") await checkOwnership(bot, run);
  if (!run.path) Object.assign(run, await createCheckout(bot, run));
  const sha = await inspect(bot, run);
  const prior = run.attempts.at(-1);
  const retry =
    run.next === "fix" &&
    prior &&
    (prior.step === "fix" || prior.step === "review") &&
    sha === prior.sha;
  requireBot(
    run.next === "review" ? sha === run.head : sha === run.base || retry,
    "The checkout changed. Inspect the local branch and request fresh verification.",
  );
  return run.next === "review" ? reviewer : worker;
}
const launch = Effect.fn("bots.launch")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  bot: SavedBot,
  run: BugCase,
  now: number,
) {
  const agent = yield* attemptIO(() => prepareStep(bot, run)).pipe(
    Effect.catch((e) => {
      run.status = "blocked";
      run.note = explain(e.cause);
      return saveCase(db, run, now).pipe(Effect.as(null));
    }),
  );
  if (!agent || !run.path || !run.branch) return;
  const attempt: BotAttempt = {
    id: "bot-" + (yield* randomUuidV4),
    agent: agent.id,
    step: run.next,
    started: now,
  };
  run.attempts.push(attempt);
  run.status = "running";
  run.note = "Launching " + agent.name;
  yield* saveCase(db, run, now, bot.version);
  const outcome = yield* deps.taskRuns
    .start(
      {
        taskId: attempt.id,
        projectId: ProjectId.make(bot.project),
        agentId: agent.id,
        title: TrimmedNonEmptyString.make(
          (bot.name + " · " + run.next + " · " + run.issue.title).slice(0, 160).trim(),
        ),
        taskBrief: "Bug report " + run.next,
        prompt: TrimmedNonEmptyString.make(
          "You are " + agent.name + ".\n" + agent.soul + "\n\n" + botPrompt(bot, run, run.next),
        ),
        workspaceStrategy: {
          type: "existing_worktree",
          worktreePath: TrimmedNonEmptyString.make(run.path),
          branch: TrimmedNonEmptyString.make(run.branch),
        },
        runtimeMode: "approval-required",
        ...(run.next === "fix" ? {} : { readOnly: true, interactionMode: "plan" as const }),
      },
      {
        workflow: { id: TaskRunId.make("workflow-step:" + attempt.id), checkout: bot.root },
        operation: { name: agent.name, maxRuns: agent.maxRuns },
      },
    )
    .pipe(Effect.result);
  if (outcome._tag === "Success") {
    attempt.thread = outcome.success.run.threadId;
    run.note = "Working · " + agent.name;
  } else {
    attempt.problem = outcome.failure.message;
    attempt.ended = now;
    run.status = "blocked";
    run.note = "Launch not confirmed. Check the chat before retrying. " + attempt.problem;
  }
  yield* saveCase(db, run, now);
});
const settle = Effect.fn("bots.settle")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  bot: SavedBot,
  r: BugCase,
  now: number,
) {
  const a = r.attempts.at(-1)!;
  const receipt = "workflow-step:" + a.id;
  const [entry] = yield* db<{
    thread_id: string;
  }>`SELECT thread_id FROM task_runs WHERE id=${receipt} AND task_id=${a.id} AND project_id=${bot.project} AND agent_id=${a.agent}`;
  const stop = (message: string) => {
    a.problem = message;
    a.ended = now;
    r.status = "blocked";
    r.note = message;
    return saveCase(db, r, now);
  };
  if (!entry) {
    if (now - a.started > 120000)
      yield* stop("Launch receipt missing. Inspect the original chat before any retry.");
    return;
  }
  const thread = ThreadId.make(entry.thread_id);
  const was = a.thread;
  a.thread = thread;
  const shell = yield* deps.threads.getThreadShell(thread);
  if (
    !shell ||
    shell.archivedAt ||
    shell.deletedAt ||
    shell.projectId !== bot.project ||
    shell.worktreePath !== r.path ||
    !r.path
  )
    return yield* stop("The task chat or checkout changed. Inspect it before continuing.");
  if (shell.activeRunId || ACTIVE_STATUSES.has(shell.status)) {
    const note =
      shell.pendingRuntimeRequest || shell.status === "waiting"
        ? "Open chat to review a pending request."
        : "Agent working";
    if (was !== thread || note !== r.note) {
      r.note = note;
      yield* saveCase(db, r, now);
    }
    return;
  }
  const runtime = shell.latestRunId;
  if (!runtime && now - a.started < 120000) return;
  if (!runtime) return yield* stop("No result was received.");
  const ids = yield* workflowRuns(db, receipt, thread, runtime);
  if (!ids.length) return yield* stop("A later chat turn cannot serve as proof for this run.");
  const records = yield* deps.threads.getThreadRecords(thread, ["messages", "turnItems"], {
    turnItemRunIds: ids,
    messageRunIds: [runtime],
  });
  const answer =
    records.messages
      .findLast((m) => m.runId === runtime && m.role === "assistant" && !m.streaming)
      ?.text.trim() ?? "";
  a.answer = answer.slice(-3000);
  if (shell.status !== "completed")
    return yield* stop("Agent run " + shell.status + ". Review the worktree before retrying.");
  const path = r.path;
  const verified = yield* attemptIO(async () => {
    const sha = await inspect(bot, r);
    const revision = await inputRevision(path);
    requireBot(sha === (await inspect(bot, r)), "Checkout changed during verification.");
    return { sha, revision };
  }).pipe(Effect.result);
  if (verified._tag === "Failure") return yield* stop(explain(verified.failure.cause));
  const items = records.turnItems.filter((i) => i.runId && ids.includes(i.runId));
  Object.assign(a, evidence(bot, a.step, items, verified.success.revision, answer));
  conclude(r, a, verified.success.sha, now);
  yield* saveCase(db, r, now);
});
export const refreshPR = Effect.fn("bots.pr")(function* (
  db: DB,
  b: SavedBot,
  r: BugCase,
  now: number,
) {
  const result = yield* attemptIO(() => monitor(b, r)).pipe(Effect.result);
  if (result._tag === "Failure") {
    r.note = explain(result.failure.cause);
    if (r.pr) {
      r.pr.checked = now;
      r.pr.checks = "Unknown · refresh failed";
    }
  } else {
    r.pr = { ...result.success, checked: now };
    if (r.pr.head !== r.reviewed || r.pr.checks === "Review expired") {
      delete r.reviewed;
      r.status = "blocked";
      r.note = "The PR changed. Prior evidence no longer applies. Review the new head on GitHub.";
    } else if (r.pr.state !== "open") {
      r.status = "closed";
      r.note = "Pull request " + r.pr.state;
    } else r.note = "Draft delivered. Merge remains with the owner.";
  }
  yield* saveCase(db, r, now);
});
export const scan = Effect.fn("bots.scan")(function* (db: DB, b: SavedBot, now: number) {
  const reports = yield* attemptIO(() => scanIssues(b)).pipe(Effect.result);
  b.scanned = now;
  if (reports._tag === "Failure") b.notice = explain(reports.failure.cause);
  else {
    let count = 0;
    for (const issue of reports.success) if ((yield* intake(db, b, issue, now)).added) count++;
    b.notice = count + " new · " + (reports.success.length - count) + " already tracked";
  }
  yield* saveBot(db, b);
});
export const tickBots = Effect.fn("bots.tick")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  now: number,
) {
  const bots = yield* botList(db);
  if (!bots.length) return;
  const live = yield* projects(db);
  const active = yield* cases(db, true);
  for (const bot of bots)
    yield* Effect.gen(function* () {
      const rows = active.filter((r) => r.bot === bot.id);
      const current = live.some((p) => p.id === bot.project && p.root === bot.root);
      const attempt = rows.find((r) => r.status === "running");
      if (attempt) yield* settle(deps, db, bot, attempt, now);
      if (!current || bot.paused) return;
      const queued = rows.findLast((r) => r.status === "queued");
      if (!attempt && queued) yield* launch(deps, db, bot, queued, now);
      for (const r of rows) {
        if (r.status === "publishing" && now - r.updated > 300000) {
          const found = yield* attemptIO(() => findDraft(bot, r)).pipe(Effect.result);
          if (found._tag === "Success" && found.success) {
            r.pr = found.success;
            r.status = "watching";
            r.note = "Recovered existing pull request.";
          } else {
            r.status = "blocked";
            r.note = "Publication interrupted. Verify GitHub before retrying the same branch.";
          }
          yield* saveCase(db, r, now);
        }
        if (r.status === "watching" && r.pr && now - r.pr.checked >= 300000)
          yield* refreshPR(db, bot, r, now);
      }
      if (bot.automatic && now - bot.scanned >= 600000) yield* scan(db, bot, now);
    }).pipe(
      Effect.catchCause(() => Effect.logWarning("Bot update deferred. Checking the next bot.")),
    );
});
export const botLoop = Effect.fn("bots.loop")(function* (deps: WorkflowRunnerDeps, db: DB) {
  yield* initBots(db);
  while (true) {
    yield* Effect.flatMap(Clock.currentTimeMillis, (now) => tickBots(deps, db, now)).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("Bot update deferred. The next tick will recheck saved work."),
      ),
    );
    yield* Effect.sleep("5 seconds");
  }
});
