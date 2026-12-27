import {
  ChatWatchError, ProjectId, ThreadId, TrimmedNonEmptyString,
  type ChatWatch, type PullRequestCheck, type PullRequestState, type StartChatWatchInput, type StopChatWatchInput,
} from "@orbit/contracts";
import { parseGitRemoteRepository } from "@orbit/shared/git";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import { SourceControlProviderRegistry } from "../sourceControl/SourceControlProviderRegistry.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { PullRequestService } from "./PullRequestService.ts";
import { resolveTarget } from "./pullRequestTarget.ts";

type Condition = ChatWatch["condition"];
interface Row {
  readonly id: string;
  readonly thread_id: string;
  readonly project_id: string;
  readonly checkout: string;
  readonly branch: string;
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly remote_branch: string | null;
  readonly observed_commit: string | null;
  readonly url: string;
  readonly condition: Condition;
  readonly deadline: string;
  readonly status: ChatWatch["status"];
  readonly result: string | null;
  readonly checked_at: string | null;
}

const POLL_MS = 60_000;
const MAX_DURATION_MS = 30 * 24 * 60 * 60_000;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const isWatchError = Schema.is(ChatWatchError);
const fail = (message: string) => new ChatWatchError({ message });
const toWatch = (row: Row): ChatWatch => ({
  id: row.id, threadId: ThreadId.make(row.thread_id), checkout: row.checkout, branch: row.branch,
  url: row.url, condition: row.condition, deadline: row.deadline, status: row.status,
  result: row.result, checkedAt: row.checked_at,
  ...(row.remote_branch === null ? { kind: "pull_request" } : { kind: "branch", remoteBranch: row.remote_branch }),
  ...(row.observed_commit === null ? {} : { commit: row.observed_commit }),
});
const ref = (target: Pick<Row, "host" | "repository" | "number" | "project_id">) => ({
  host: TrimmedNonEmptyString.make(target.host), repository: TrimmedNonEmptyString.make(target.repository),
  number: target.number, projectId: ProjectId.make(target.project_id), allowStale: false,
});
const safeTargetUrl = (raw: string) => {
  try {
    const value = new URL(raw);
    return value.protocol === "https:" && !value.username && !value.password ? value : null;
  } catch {
    return null;
  }
};

export function evaluateChatWatch(condition: Condition, state: PullRequestState, checks: ReadonlyArray<PullRequestCheck>) {
  if (condition === "merged" || condition === "closed") {
    if (state === "merged") return { status: "matched", result: "The pull request was merged." } as const;
    if (state === "closed") return {
      status: condition === "closed" ? "matched" : "unavailable",
      result: "The pull request closed without merging.",
    } as const;
    return { status: "watching", result: "The pull request is open." } as const;
  }

  const observed = checks.filter((check) => !check.placeholder);
  const failed = observed.filter((check) => check.status === "failure");
  const successful = observed.filter((check) => check.status === "success");
  const cancelled = observed.filter((check) => check.status === "cancelled");
  const skipped = observed.filter((check) => check.status === "skipped" || check.status === "neutral");
  const awaiting = observed.filter((check) => check.status === "pending" || check.status === "action-required");
  const complete = observed.length > 0 && observed.length === checks.length && awaiting.length === 0;
  if (condition === "checks_fail" && failed.length > 0) {
    return { status: "matched", result: `${failed.length} CI ${failed.length === 1 ? "check failed" : "checks failed"}.` } as const;
  }
  if (condition === "checks_pass" && complete && failed.length === 0 && cancelled.length === 0 && successful.length > 0) {
    return { status: "matched", result: "CI checks passed." } as const;
  }
  if (condition === "checks_finish" && complete) {
    return { status: "matched", result: `CI checks finished · ${successful.length} passed · ${failed.length} failed · ${cancelled.length} cancelled · ${skipped.length} skipped or neutral.` } as const;
  }
  if (state !== "open") return { status: "unavailable", result: `The pull request is ${state} and the CI condition was not met.` } as const;
  return {
    status: "watching",
    result: !observed.length ? "The host has not reported any checks yet."
      : !complete ? "Waiting for check results."
      : "The latest check results did not match your condition.",
  } as const;
}

const checkoutFor = Effect.fn("ChatWatch.checkoutFor")(function* (threadId: ThreadId) {
  const threads = yield* ThreadManagementService;
  const projects = yield* ProjectService;
  const git = yield* GitVcsDriver;
  const fs = yield* FileSystem.FileSystem;
  const shell = yield* threads.getThreadShell(threadId);
  if (!shell || shell.archivedAt !== null || shell.deletedAt !== null) return yield* fail("This chat is unavailable or archived.");
  const project = yield* projects.getById(shell.projectId);
  if (Option.isNone(project)) return yield* fail("This chat’s project is unavailable.");
  const path = shell.worktreePath ?? project.value.workspaceRoot;
  const cwd = yield* fs.realPath(path);
  const branch = (yield* git.execute({ operation: "ChatWatch.branch", cwd, args: ["branch", "--show-current"] })).stdout.trim();
  if (!branch || (shell.branch !== null && branch !== shell.branch)) return yield* fail("Switch back to this chat’s Git branch to start or continue its watch.");
  return { path, cwd, branch, projectId: shell.projectId };
});

const branchTargetFor = Effect.fn("ChatWatch.branchTargetFor")(function* (checkout: { cwd: string; branch: string }) {
  const git = yield* GitVcsDriver;
  const providers = yield* SourceControlProviderRegistry;
  const localRef = `refs/heads/${checkout.branch}`;
  const upstream = yield* git.execute({
    operation: "ChatWatch.upstream", cwd: checkout.cwd,
    args: ["for-each-ref", "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)", "--", localRef],
  });
  const [, upstreamRemote, upstreamRef] = upstream.stdout.split("\n").map((line) => line.split("\0"))
    .find(([refName]) => refName === localRef) ?? [];
  const remoteName = upstreamRemote || "origin";
  const remoteRef = upstreamRef || localRef;
  if (remoteName === "." || !remoteRef.startsWith("refs/heads/")) {
    return yield* fail("This branch needs an upstream on a supported CI host.");
  }
  const remoteBranch = remoteRef.slice("refs/heads/".length);
  const remote = (yield* git.execute({
    operation: "ChatWatch.remote", cwd: checkout.cwd,
    args: ["remote", "get-url", "--", remoteName], allowNonZeroExit: true,
  })).stdout.trim();
  const recognized = sourceControlDefinitions.recognizeRemote(remote);
  const parsed = parseGitRemoteRepository(remote);
  if (!recognized || !parsed) return yield* fail("Connect a GitHub remote to watch CI on this branch.");
  const provider = yield* providers.get(recognized.kind);
  if (!provider.readBranchChecks) return yield* fail("Branch CI watches are not available for this remote’s host.");
  const host = new URL(recognized.baseUrl).host;
  const repository = parsed.path;
  const url = new URL(`/${repository.split("/").map(encodeURIComponent).join("/")}/tree/${remoteBranch.split("/").map(encodeURIComponent).join("/")}`, `https://${host}`).href;
  return { host, repository, url, number: 0, remote_branch: remoteBranch, read: provider.readBranchChecks };
});

export const listChatWatches = Effect.fn("ChatWatch.list")(function* ({ threadId }: { threadId: ThreadId }) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<Row>`
    SELECT * FROM chat_watches WHERE thread_id = ${threadId}
      ORDER BY status = 'watching' DESC, created_at DESC, rowid DESC LIMIT 20
  `.pipe(Effect.mapError(() => fail("Chat watches could not be loaded.")));
  return { watches: rows.map(toWatch) };
});

export const startChatWatch = Effect.fn("ChatWatch.start")(function* (input: StartChatWatchInput) {
  const sql = yield* SqlClient.SqlClient;
  const pullRequests = yield* PullRequestService;
  const now = yield* Clock.currentTimeMillis;
  const deadline = Date.parse(input.deadline);
  if (deadline <= now || deadline > now + MAX_DURATION_MS) {
    return yield* fail("Choose a future deadline within 30 days.");
  }
  const checkout = yield* checkoutFor(input.threadId).pipe(
    Effect.mapError((cause) => isWatchError(cause) ? cause : fail("The original Git checkout is unavailable.")),
  );
  if (checkout.path !== input.checkout || (input.branch !== null && input.branch !== checkout.branch)) {
    return yield* fail("The chat changed checkout. Reopen the watch setup and try again.");
  }
  const target = yield* Effect.gen(function* () {
    if (input.url === undefined) {
      if (input.condition === "merged" || input.condition === "closed") {
        return yield* fail("Choose a CI check condition for a branch watch.");
      }
      return yield* branchTargetFor(checkout).pipe(
        Effect.mapError((cause) => isWatchError(cause) ? cause : fail("Orbit could not resolve this checkout’s Git remote.")),
      );
    }
    const address = safeTargetUrl(input.url);
    if (!address) return yield* fail("Enter an HTTPS pull request URL without credentials.");
    address.search = "";
    address.hash = "";
    const resolved = yield* resolveTarget({ url: address.href }, undefined).pipe(
      Effect.mapError(() => fail("Enter a pull request URL from a source-control host supported by Orbit.")),
    );
    return { ...resolved, remote_branch: null };
  });
  const existing = sql<Row>`
    SELECT * FROM chat_watches WHERE thread_id = ${input.threadId} AND host = ${target.host}
      AND repository = ${target.repository} AND number = ${target.number} AND condition = ${input.condition}
      AND remote_branch IS ${target.remote_branch} AND status = 'watching'
      AND (remote_branch IS NULL OR (checkout = ${checkout.cwd} AND branch = ${checkout.branch}))
  `;
  const [active] = yield* existing.pipe(Effect.mapError(() => fail("Existing watches could not be checked.")));
  if (active && Date.parse(active.deadline) > now) return toWatch(active);
  if (active) {
    yield* sql`UPDATE chat_watches SET status = 'expired', result = 'Deadline reached before the condition was observed.'
      WHERE id = ${active.id} AND status = 'watching' AND deadline <= ${iso(now)}`.pipe(
      Effect.mapError(() => fail("The expired watch could not be updated.")),
    );
  }
  if (target.remote_branch !== null) {
    yield* target.read({
      cwd: checkout.cwd, host: target.host, repository: target.repository, branch: target.remote_branch, headOnly: true,
    }).pipe(Effect.mapError(() => fail("Orbit could not read the published branch. Push the branch and check your source-control connection.")));
  } else {
    const summary = yield* pullRequests.summary(ref({ ...target, project_id: checkout.projectId }), {
      recoverTransientFailure: false, bypassCache: true,
    }).pipe(Effect.mapError(() => fail("Orbit could not read this pull request. Check the URL and source-control connection.")));
    if (summary.headBranch !== checkout.branch) return yield* fail("The pull request’s head branch differs from this chat’s checkout.");
  }
  const latest = yield* checkoutFor(input.threadId).pipe(Effect.mapError(() => fail("The chat checkout changed during setup.")));
  if (latest.cwd !== checkout.cwd || latest.branch !== checkout.branch || latest.projectId !== checkout.projectId) {
    return yield* fail("The chat checkout changed during setup.");
  }
  const id = yield* randomUuidV4;
  const [created] = yield* sql<Row>`
    INSERT INTO chat_watches (id, thread_id, project_id, checkout, branch, url, host, repository, number, remote_branch, condition, deadline, status, next_poll, created_at)
    VALUES (${id}, ${input.threadId}, ${checkout.projectId}, ${checkout.cwd}, ${checkout.branch}, ${target.url}, ${target.host},
      ${target.repository}, ${target.number}, ${target.remote_branch}, ${input.condition}, ${iso(deadline)}, 'watching', ${iso(now)}, ${iso(now)})
    ON CONFLICT DO NOTHING RETURNING *
  `.pipe(Effect.mapError(() => fail("The watch could not be saved.")));
  if (created) return toWatch(created);
  const [saved] = yield* existing.pipe(Effect.mapError(() => fail("The watch could not be loaded.")));
  if (!saved) return yield* fail("The watch changed while it was being started. Try again.");
  return toWatch(saved);
});

export const stopChatWatch = Effect.fn("ChatWatch.stop")(function* (input: StopChatWatchInput) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE chat_watches SET status = 'stopped', result = 'You stopped this watch.'
    WHERE id = ${input.id} AND thread_id = ${input.threadId} AND status = 'watching'`.pipe(
    Effect.mapError(() => fail("The watch could not be stopped.")),
  );
  const [row] = yield* sql<Row>`SELECT * FROM chat_watches WHERE id = ${input.id} AND thread_id = ${input.threadId}`.pipe(
    Effect.mapError(() => fail("The watch could not be loaded.")),
  );
  if (!row) return yield* fail("The watch is unavailable in this chat.");
  return toWatch(row);
});

export const pollChatWatches = Effect.fn("ChatWatch.poll")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pullRequests = yield* PullRequestService;
  const now = yield* Clock.currentTimeMillis;
  const rows = yield* sql<Row>`
    SELECT * FROM chat_watches WHERE status = 'watching' AND (next_poll <= ${iso(now)} OR deadline <= ${iso(now)})
    ORDER BY next_poll LIMIT 12
  `;
  yield* Effect.forEach(rows, (row) => Effect.gen(function* () {
    const stopAt = Date.parse(row.deadline);
    const save = (status: Row["status"], result: string, checkedAt: number, commit = row.observed_commit) => sql`
      UPDATE chat_watches SET status = ${status}, result = ${result}, checked_at = ${iso(checkedAt)}, observed_commit = ${commit},
        next_poll = ${iso(Math.min(checkedAt + POLL_MS, stopAt))}
      WHERE id = ${row.id} AND status = 'watching'
    `;
    const expire = (time: number) => save("expired", row.result
      ? `Deadline reached. Last observation: ${row.result}`
      : "Deadline reached before the condition was observed.", time);
    if (now >= stopAt) return yield* expire(now);
    const checkout = yield* checkoutFor(ThreadId.make(row.thread_id)).pipe(Effect.option);
    if (Option.isNone(checkout) || checkout.value.projectId !== row.project_id ||
        checkout.value.cwd !== row.checkout || checkout.value.branch !== row.branch) {
      return yield* save("unavailable", "The original chat, branch, or checkout is unavailable.", now);
    }

    const originalCheckout = checkout.value;
    if (row.remote_branch !== null) {
      const target = yield* branchTargetFor(originalCheckout).pipe(Effect.option);
      const matches = (candidate: typeof target) => Option.isSome(candidate) &&
        candidate.value.host === row.host && candidate.value.repository === row.repository &&
        candidate.value.remote_branch === row.remote_branch;
      if (Option.isNone(target) || !matches(target)) {
        return yield* save("unavailable", "The original Git remote or upstream branch changed.", now);
      }
      const checked = yield* target.value.read({
        cwd: originalCheckout.cwd, host: row.host, repository: row.repository, branch: row.remote_branch,
      }).pipe(Effect.option, Effect.timeoutOption("15 seconds"), Effect.map(Option.flatten));
      const latest = yield* checkoutFor(ThreadId.make(row.thread_id)).pipe(Effect.option);
      const source = Option.isSome(latest) ? yield* branchTargetFor(latest.value).pipe(Effect.option) : Option.none();
      const at = yield* Clock.currentTimeMillis;
      if (at >= stopAt) return yield* expire(at);
      if (Option.isNone(latest) || latest.value.projectId !== row.project_id ||
          latest.value.cwd !== row.checkout || latest.value.branch !== row.branch || !matches(source)) {
        return yield* save("unavailable", "The original chat, checkout, or upstream branch changed.", at);
      }
      if (Option.isNone(checked)) {
        return yield* save("watching", "Orbit could not verify the published branch’s CI. It will check again.", at, null);
      }
      const result = evaluateChatWatch(row.condition, "open", checked.value.checks);
      return yield* save(result.status, result.result, at, checked.value.commit);
    }

    const target = ref(row);
    const probe = row.condition === "merged" || row.condition === "closed"
      ? pullRequests.summary(target, { recoverTransientFailure: false, bypassCache: true }).pipe(
          Effect.map((summary) => ({ headBranch: summary.headBranch, state: summary.state, checks: [] as ReadonlyArray<PullRequestCheck> })),
        )
      : pullRequests.detail(target).pipe(Effect.map(({ headBranch, state, checks }) => ({ headBranch, state, checks })));
    const change = yield* probe.pipe(Effect.option, Effect.timeoutOption("15 seconds"), Effect.map(Option.flatten));
    const latest = yield* checkoutFor(ThreadId.make(row.thread_id)).pipe(Effect.option);
    const at = yield* Clock.currentTimeMillis;
    if (at >= stopAt) return yield* expire(at);
    if (Option.isNone(latest) || latest.value.projectId !== row.project_id ||
        latest.value.cwd !== row.checkout || latest.value.branch !== row.branch) {
      return yield* save("unavailable", "The original chat, branch, or checkout is unavailable.", at);
    }
    if (Option.isNone(change)) return yield* save("watching", "Orbit could not reach the pull request host. It will check again.", at);
    if (change.value.headBranch !== row.branch) {
      return yield* save("unavailable", "The pull request no longer uses the branch from your chat.", at);
    }
    const result = evaluateChatWatch(row.condition, change.value.state, change.value.checks);
    yield* save(result.status, result.result, at);
  }), { concurrency: 3, discard: true });
});
