import {
  CheckpointRef,
  TaskRunError,
  TaskRunPublication,
  type TaskRunPublishInput,
  type TaskRunPublishResult,
} from "@orbit/contracts";
import { randomUuidV4 } from "@orbit/provider-core/server/randomUuid";
import * as KeyedLock from "@orbit/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as SqlClient from "effect/sql/SqlClient";

import { sendComputerCommand } from "../computer/ComputerClient.ts";
import { CheckpointStore } from "../checkpointing/CheckpointStore.ts";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import { verificationFor } from "../workspace/verification.ts";
import { TaskRunService } from "./TaskRunService.ts";

const checkoutLocks = Effect.runSync(KeyedLock.make<string>());
const fail = (message: string) => Effect.fail(new TaskRunError({ reason: "failed", message }));
const isTaskRunError = Schema.is(TaskRunError);

export const publishTaskRun = Effect.fn("TaskRun.publish")(function* (
  input: TaskRunPublishInput,
  refreshStatus: (cwd: string) => Effect.Effect<void>,
): Effect.fn.Return<TaskRunPublishResult, TaskRunError,
  TaskRunService | ThreadManagement.ThreadManagementService | ProjectService |
  Git.GitVcsDriver | FileSystem.FileSystem | Digest.Digest | CheckpointStore | SqlClient.SqlClient> {
  const tasks = yield* TaskRunService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService;
  const fs = yield* FileSystem.FileSystem;
  const git = yield* Git.GitVcsDriver;
  const checkpoints = yield* CheckpointStore;
  const digest = yield* Digest.Digest;
  const sql = yield* SqlClient.SqlClient;
  const hash = (value: string) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(value)).pipe(Effect.map(Hex.encode));
  const { runs } = yield* tasks.list({});
  const run = runs.find((row) => row.id === input.runId);
  if (!run?.agentId) return yield* fail("This agent run is no longer available.");
  const recordPublication = (publication: TaskRunPublication) =>
    Schema.encodeEffect(Schema.fromJsonString(TaskRunPublication))(publication).pipe(
      Effect.flatMap((value) => sql`UPDATE task_runs SET publication = ${value} WHERE id = ${run.id}`),
      Effect.ignore({ log: true }),
    );
  const project = yield* projects.getById(run.projectId).pipe(
    Effect.mapError(() => new TaskRunError({ reason: "failed", message: "The run project could not be loaded." })),
  );
  const readShell = threads.getThreadShell(run.threadId).pipe(
    Effect.mapError(() => new TaskRunError({ reason: "failed", message: "The run chat could not be loaded." })),
  );
  const shell = yield* readShell;
  if (!shell || shell.projectId !== run.projectId || Option.isNone(project)) {
    return yield* fail("The run checkout is unavailable.");
  }

  const cwd = yield* fs.realPath(shell.worktreePath ?? project.value.workspaceRoot).pipe(
    Effect.mapError(() => new TaskRunError({ reason: "failed", message: "The run checkout is unavailable." })),
  );

  const exec = (args: ReadonlyArray<string>, options?: Partial<Pick<Git.ExecuteGitInput, "maxOutputBytes" | "allowNonZeroExit" | "timeoutMs">>) =>
    git.execute({ cwd, operation: "TaskRun.publish.git", args, ...options });
  const read = (args: ReadonlyArray<string>) => exec(args).pipe(Effect.map((result) => result.stdout.trim()));
  const checkUnchanged = Effect.gen(function* () {
    const current = yield* readShell;
    const { runs: currentRuns } = yield* tasks.list({ taskId: run.taskId });
    if (current?.status !== "completed" || current.archivedAt !== null || current.deletedAt !== null ||
        current.projectId !== run.projectId || current.branch !== shell.branch || current.worktreePath !== shell.worktreePath ||
        current.latestRunId !== shell.latestRunId || currentRuns[0]?.id !== run.id) {
      return yield* fail("Review the latest completed run in its original checkout before publishing.");
    }
    const outcome = yield* Effect.promise(() => sendComputerCommand({ cmd: "workflow", op: "task_done_at", task_id: run.taskId }));
    const approvedAt = outcome.kind === "reply" && outcome.reply.ok === true ? outcome.reply.approvedAtMs : null;
    if (typeof approvedAt !== "number" || !Number.isFinite(approvedAt)) {
      return yield* fail("Approve this run on the task before publishing.");
    }
    return approvedAt;
  });

  return yield* checkoutLocks.withLock(cwd, Effect.gen(function* () {
    const approvedAt = yield* checkUnchanged;
    const projection = yield* threads.getThreadProjection(run.threadId);
    const runtime = projection.runs.find((item) => item.id === shell.latestRunId);
    const end = projection.checkpoints.find((checkpoint) =>
      checkpoint.runId === runtime?.id && checkpoint.appRunOrdinal === runtime?.ordinal && checkpoint.status === "ready");
    if (!runtime?.completedAt || !end || DateTime.toEpochMillis(runtime.requestedAt) < Date.parse(run.startedAt) ||
        DateTime.toEpochMillis(runtime.completedAt) > approvedAt) {
      return yield* fail("There is no recorded diff for the approved run yet.");
    }
    let original = run;
    const visited = new Set([original.id]);
    while (original.revisesRunId) {
      const prior = runs.find((item) => item.id === original.revisesRunId && item.taskId === run.taskId && item.threadId === run.threadId);
      if (!prior || prior.startedAt > original.startedAt || visited.has(prior.id)) {
        return yield* fail("The original run checkpoint is unavailable.");
      }
      visited.add(prior.id);
      original = prior;
    }
    const first = projection.runs.filter((item) => DateTime.toEpochMillis(item.requestedAt) >= Date.parse(original.startedAt))
      .reduce((lowest, item) => Math.min(lowest, item.ordinal), runtime.ordinal);
    const scope = projection.checkpointScopes.find((item) => item.id === end.scopeId);
    if (!scope || (yield* fs.realPath(scope.cwd)) !== cwd || (yield* fs.realPath(yield* read(["rev-parse", "--show-toplevel"]))) !== cwd) {
      return yield* fail("The recorded diff belongs to a different checkout.");
    }
    const prior = projection.checkpoints.filter((item) =>
      item.scopeId === end.scopeId && item.appRunOrdinal !== null && item.appRunOrdinal < first)
      .sort((a, b) => b.ordinalWithinScope - a.ordinalWithinScope)[0];
    const startRef = prior?.ref ?? (yield* checkpointRefForScopeOrdinal({ scopeId: scope.id, ordinalWithinScope: 0 }));
    const tree = (ref: string) => read(["rev-parse", "--verify", `${ref}^{tree}`]);
    const [baseTree, approvedTree, branch, head] = yield* Effect.all([
      tree(startRef),
      tree(end.ref),
      read(["branch", "--show-current"]),
      read(["rev-parse", "--verify", "HEAD"]),
    ]);
    if (!branch || (shell.branch !== null && branch !== shell.branch)) {
      return yield* fail("Switch back to the run’s original branch before publishing.");
    }
    if (baseTree === approvedTree) return yield* fail("The approved run has no file changes to commit.");

    const status = yield* git.statusDetails(cwd);
    const target = yield* git.resolvePushTarget(cwd, { branch, hasUpstream: status.hasUpstream });
    if (!target) return yield* fail("Configure a push remote for this branch first.");
    const addresses = (yield* read(["remote", "get-url", "--push", "--all", "--", target.remoteName])).split("\n");
    const address = addresses[0];
    if (!address || addresses.length !== 1) return yield* fail("The push destination must resolve to one remote.");
    const ref = `refs/heads/${target.branchName}`;
    const destination = `${target.remoteName}/${target.branchName}`;
    const advertised = yield* exec(["ls-remote", "--heads", "--", address], { timeoutMs: 25_000 });
    if (advertised.stdoutTruncated) return yield* fail("Orbit could not check the full set of remote branches.");
    const remoteRefs = advertised.stdout.split("\n").map((line) => line.split("\t"));
    const remoteHead = remoteRefs.find((line) => line[1] === ref)?.[0] ?? "";
    const runMarker = `Orbit-Task-Run: ${yield* hash(run.id)}`;
    const existing = (yield* tree(head)) === approvedTree &&
      (yield* read(["log", "-1", "--format=%B", head])).split("\n").includes(runMarker);
    if (!existing) {
      const history=(yield* tasks.list({history:{runId:run.id,limit:1}})).runs[0]?.history;
      if (!history || history.runtimeId!==runtime.id) return yield* fail("The approved run changed. Review the latest result before publishing.");
      const records=yield* threads.getThreadRecords(run.threadId,["turnItems"],{turnItemRunIds:history.runtimeIds});
      const evidence=yield* Effect.promise(()=>verificationFor(cwd,
        records.turnItems.filter(i=>i.runId && history.runtimeIds.includes(i.runId)),run.skillContext?.requiredChecks??[]));
      if (evidence.blocked) return yield* fail(evidence.detail);
    }
    const base = existing ? yield* read(["rev-parse", "--verify", `${head}^1`]) : head;
    if ((yield* tree(base)) !== baseTree) {
      return yield* fail("The base commit differs from the run’s original checkpoint. Review the checkout before publishing.");
    }
    if (remoteHead !== base && !(existing && remoteHead === head) &&
        (remoteHead !== "" || !remoteRefs.some((line) => line[0] === base))) {
      return yield* fail("The destination is out of sync with the run’s base commit. Sync the branch before publishing.");
    }
    const token = yield* hash([run.id, runtime.id, approvedAt, cwd, branch, head, baseTree, approvedTree, address, ref, remoteHead].join("\0"));
    if (input.confirmation && input.confirmation.token !== token) {
      return yield* fail("The branch, changes, or destination changed. Review the publish preview again.");
    }

    const headTree = existing ? approvedTree : baseTree;
    const checkIndex = Effect.gen(function* () {
      const indexTree = yield* read(["write-tree"]);
      if (indexTree !== headTree && indexTree !== approvedTree) {
        return yield* fail("Unstage the existing index changes before publishing this run.");
      }
    });
    yield* checkIndex;
    // Capture in an isolated index to compare the actual checkout, including untracked files, with the approved snapshot.
    const liveRef = CheckpointRef.make(`refs/orbit/publish-preview/${yield* randomUuidV4}`);
    const liveTree = yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: liveRef }).pipe(
      Effect.andThen(tree(liveRef)),
      Effect.ensuring(checkpoints.deleteCheckpointRefs({ cwd, checkpointRefs: [liveRef] }).pipe(Effect.ignore)),
    );
    if (liveTree !== approvedTree) {
      return yield* fail("The checkout contains changes outside the approved diff. Review or move them before publishing.");
    }
    if (!input.confirmation) {
      if (existing && remoteHead === head) {
        const result = { status: "pushed", commit: head, destination } as const;
        yield* recordPublication(result);
        return result;
      }
      const result = yield* exec(["diff", "--no-ext-diff", "--no-textconv", "--binary", baseTree, approvedTree, "--"],
        { maxOutputBytes: 1_000_000 });
      if (result.stdoutTruncated) return yield* fail("The diff is too large to review in Chat.");
      return { status: "preview", token, checkout: cwd, branch, destination, diff: result.stdout, commit: existing ? head : null } as const;
    }

    if ((yield* checkUnchanged) !== approvedAt) {
      return yield* fail("The approval changed. Review the publish preview again.");
    }
    if ((yield* read(["rev-parse", "--verify", "HEAD"])) !== head ||
        (yield* read(["branch", "--show-current"])) !== branch) {
      return yield* fail("The branch changed. Review the publish preview again.");
    }
    let commit = head;
    if (!existing) {
      const operationPaths = (yield* read(["rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD",
        "--git-path", "CHERRY_PICK_HEAD", "--git-path", "REVERT_HEAD", "--git-path", "rebase-merge",
        "--git-path", "rebase-apply"])).split("\n");
      if (Option.isSome(yield* Effect.findFirst(operationPaths, (path) => fs.exists(path)))) {
        return yield* fail("Finish the Git operation in this checkout before publishing.");
      }
      yield* checkIndex;
      // Stage the immutable checkpoint instead of rereading files that could change during commit.
      yield* exec(["read-tree", approvedTree]);
      if ((yield* read(["write-tree"])) !== approvedTree || (yield* read(["branch", "--show-current"])) !== branch) {
        return yield* fail("The index or branch changed. Review the publish preview again.");
      }
      const result = yield* git.commit(cwd, input.confirmation.message, runMarker).pipe(Effect.mapError(() =>
        new TaskRunError({ reason: "failed", message: "The commit failed. Check Git hooks and identity, then reopen the preview to try again." }),
      ));
      commit = result.commitSha;
    }
    if ((yield* tree(commit)) !== approvedTree ||
        (yield* read(["rev-parse", "--verify", `${commit}^1`])) !== base ||
        (yield* read(["branch", "--show-current"])) !== branch) {
      const result = { status: "push_failed", commit, destination } as const;
      yield* recordPublication(result);
      return { ...result, detail: "The local commit differs from the approved preview. Review it before pushing." };
    }
    if (remoteHead === commit) {
      const result = { status: "pushed", commit, destination } as const;
      yield* recordPublication(result);
      return result;
    }
    yield* recordPublication({ status: "committed", commit, destination });

    // The only permitted existing target is the exact parent of this commit. Pin that ref for the push.
    const pushed = yield* exec(["push", "--no-follow-tags", "--recurse-submodules=no",
      `--force-with-lease=${ref}:${remoteHead}`, "--", address, `${commit}:${ref}`], { timeoutMs: 90_000 })
      .pipe(Effect.isSuccess);
    const result = { status: pushed ? "pushed" : "push_failed", commit, destination } as const;
    yield* recordPublication(result);
    return pushed ? result :
      { ...result, detail: "The commit is saved locally. Check the remote and reopen the preview to retry the push." };
  }).pipe(
    Effect.ensuring(input.confirmation ? refreshStatus(cwd) : Effect.void),
    Effect.mapError((cause) => isTaskRunError(cause) ? cause :
      new TaskRunError({ reason: "failed", message: "Orbit could not verify or publish the run checkout. Check the Git status and remote." })),
  ));
});
