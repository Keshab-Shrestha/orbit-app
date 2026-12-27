import {withAssignmentLaunchLock} from "../agents/prepareAgentAssignment.ts";
import {claimedByTeam} from "../goals/OutputClaims.ts";
import { auditExperience, experiences } from "./Experience.ts";
import { ProjectId, TaskRunId, ThreadId, TrimmedNonEmptyString } from "@orbit/contracts";
import {
  budget,
  operationBudget,
  running,
  operationPrompt,
  type Operation,
  type OperationItem,
  type Attempt,
} from "@orbit/shared/operation";
import * as Effect from "effect/Effect";
import { agentLimit, workspaceHold } from "../background/MacResources.ts";
import { ACTIVE_STATUSES } from "../taskRuns/TaskRunService.ts";
import { workspaceStamp } from "../goals/WorkspaceContinuity.ts";
import { projectMap, batchSources, staleInputs } from "../goals/ProjectMap.ts";
import { auditBatch, auditItems } from "./ProjectImpact.ts";
import { fingerprints, recorded } from "../goals/ProjectAudit.ts";
import { fileEvidence } from "../goals/Execution.ts";
import { requiredChecks } from "@orbit/shared/runEvidence";
import { verificationFor } from "../workspace/verification.ts";
import { needsReceipt, receiptWarning } from "../orchestration-v2/ExecutionControls.ts";
import { verifyReport,workflowRuns } from "./WorkflowChecks.ts";
import { workflowUsage } from "./WorkflowInsights.ts";
import type { WorkflowRunnerDeps } from "./SidecarWorkflowRunner.ts";
import {
  eligible,
  memberKey,
  roster,
  initOperations,
  readOperation,
  saveOperation,
  type DB,
  type Member,
} from "./OperationStore.ts";

export function block(item: OperationItem, reason: string, now: number) {
  item.phase = "blocked";
  item.note = reason;
  item.ended = now;
  item.attention = false;
}
export function retryItem(
  op: Operation,
  item: OperationItem,
  reason: string,
  now: number,
  review: boolean,
) {
  const count = item.attempts.filter((a) => a.review === review).length;
  if (count > op.spec.retries || op.stopped) {
    block(item, reason + " Review the last attempt before trying again.", now);
    return;
  }
  item.phase = review ? "review" : "queued";
  item.note = reason;
  item.next = now + Math.min(300000, 15000 * 2 ** Math.max(0, count - 1));
}
export function nextMember(op: Operation, item: OperationItem, members: Member[]) {
  const review = item.phase === "review";
  const ids = review ? [op.spec.reviewer] : op.spec.workers;
  const previous = item.attempts.findLast((a) => a.review === review);
  const load = new Map<string, number>();
  for (const row of op.items.filter(running)) {
    const id = row.attempts.at(-1)!.agent;
    load.set(id, (load.get(id) ?? 0) + 1);
  }
  const failures=new Map<string,number>();
  for(const run of op.items.flatMap(i=>i.attempts).filter(a=>a.finished&&a.review===review).sort((a,b)=>b.started-a.started).slice(0,20))
    if(run.note)failures.set(run.agent,(failures.get(run.agent)??0)+1);
  return members
    .filter(
      (a) =>
        ids.includes(a.id) &&
        op.agents[a.id] === memberKey(a) &&
        eligible(a, !review && !!item.output) &&
        (load.get(a.id) ?? 0) < a.maxRuns,
    )
    .sort(
      (a, b) =>
        Number(a.id === previous?.agent) - Number(b.id === previous?.agent) ||
        (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) ||
        Number(a.status === "working") - Number(b.status === "working") ||
        (failures.get(a.id)??0)-(failures.get(b.id)??0),
    )[0];
}
const identity = (op: Operation, item: OperationItem) =>
  "operation:" + op.id + ":" + item.index + ":" + item.attempts.length;
const outputValue = (op: Operation, item: OperationItem) =>
  Effect.promise(async () =>
    item.output ? ((await fingerprints(op.root, [item.output]))[0] ?? "unknown") : "",
  );
const reportChange = (item: OperationItem, current: string, now: number) => {
  item.pending = current;
  block(
    item,
    "Output changed or became unavailable. Compare " +
      item.output +
      " with the previous attempt before authorizing another write.",
    now,
  );
};
const readResult = Effect.fn("operation.result")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  op: Operation,
  item: OperationItem,
  now: number,
) {
  const attempt = item.attempts.at(-1)!;
  const [receipt] = yield* db<{
    thread_id: string;
    initial_message_id: string;
  }>`SELECT thread_id,initial_message_id FROM task_runs WHERE task_id=${attempt.id} AND id=${"workflow-step:" + attempt.id} AND project_id=${op.spec.project} AND agent_id=${attempt.agent}`;
  if (!receipt) {
    const [found] = yield* db<{
      thread_id: string;
    }>`SELECT r.thread_id FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
   WHERE t.project_id=${op.spec.project} AND json_extract(r.payload_json,'$.userMessageId')=${"task-run-message:workflow-step:" + attempt.id} AND t.deleted_at IS NULL LIMIT 1`;
    if (found) attempt.thread = found.thread_id;
    if (now - attempt.started > 60000) {
      item.attention = true;
      item.note =
        "Launch unconfirmed. Inspect the project before continuing. Orbit will not replay this action.";
    }
    return;
  }
  attempt.thread = receipt.thread_id;
  const ref = ThreadId.make(receipt.thread_id);
  const shell = yield* deps.threads.getThreadShell(ref);
  const attention = (message: string) => {
    item.attention = true;
    item.note = message;
  };
  if (
    !shell ||
    shell.deletedAt ||
    shell.archivedAt ||
    shell.projectId !== op.spec.project ||
    (shell.worktreePath ?? op.root) !== op.root
  ) {
    attention(
      "The original chat or workspace is unavailable. Check the project and restore access.",
    );
    return;
  }
  attempt.model = shell.modelSelection?.model ?? "";
  if (shell.activeRunId || ACTIVE_STATUSES.has(shell.status)) {
    if (shell.pendingRuntimeRequest || shell.status === "waiting")
      attention("Open the agent chat to review the pending request.");
    else {
      item.attention = false;
      item.note = "";
    }
    return;
  }
  const runtime = shell.latestRunId;
  if (!runtime) {
    if (now - attempt.started > 60000)
      attention("No result has arrived. Inspect the original agent chat before continuing.");
    return;
  }
  const ids=yield* workflowRuns(db,"workflow-step:"+attempt.id,ref,runtime);
  const owned=ids.length>0;
  if (!owned) {
    attention("A different turn is now active in this chat. Check its result before continuing.");
    return;
  }
  const records = yield* deps.threads.getThreadRecords(ref, ["messages", "turnItems"], {
    turnItemRunIds: ids, messageRunIds:[runtime],
  });
  const items = records.turnItems.filter((i) => i.runId && ids.includes(i.runId));
  const receiptNeeded = needsReceipt(items);
  const text =
    records.messages
      .findLast((m) => m.runId === runtime && m.role === "assistant" && !m.streaming)
      ?.text.trim() ?? "";
  const [usage] = yield* workflowUsage(db, op.spec.project, [attempt.id]);
  attempt.tokens = usage?.tokens ?? null;
  attempt.finished = now;
  item.attention = false;
  const current = yield* outputValue(op, item);
  function fail(reason: string, review: boolean, canRetry: boolean) {
    attempt.note = reason;
    if (item.output && (current === "unknown" || current !== item.baseline)) {
      reportChange(item, current, now);
      return;
    }
    if (canRetry && receiptNeeded) block(item, reason+" "+receiptWarning, now);
    else if (canRetry && !op.stopped) retryItem(op, item, reason, now, review);
    else block(item, reason, now);
  }
  const changes = yield* Effect.promise(() => fileEvidence(op.root, [], items));
  if (changes.files.some((f) => attempt.review || f !== item.output.normalize("NFC"))) {
    fail(
      "Unexpected file changes. Inspect the chat and files before proceeding.",
      attempt.review,
      false,
    );
    op.paused = true;
    return;
  }
  if (shell.status !== "completed") {
    fail(
      "The agent run " + shell.status + ". Check the original chat.",
      attempt.review,
      shell.status === "failed" && (!item.output || attempt.review),
    );
    return;
  }
  const required=attempt.review ? [] : requiredChecks(op.spec.instruction,op.spec.criteria);
  const observed=yield* Effect.promise(()=>verificationFor(op.root,items,required));
  if (observed.blocked) {
    fail(observed.detail,attempt.review,false);
    return;
  }
  if(item.output&&item.sources){
    const map=yield* Effect.promise(()=>projectMap(op.root));
    const inputs=staleInputs(map,item.sources);
    if(map.stamp!==op.stamp||inputs.length){
      item.pending=current;
      block(item,map.unavailable??("Source changed during work · "+inputs.slice(0,4).join(", ")+". Inspect before retrying."),now);
      return;
    }
    if(!attempt.review)item.sources=batchSources(map,op.spec,item.item,item.output);
  }
  if (attempt.review) {
    if (current !== item.baseline) {
      reportChange(item, current, now);
      return;
    }
    const last = text.split(/\r?\n/).at(-1)?.trim() ?? "";
    if (/^Changes:\s+\S/i.test(last)) {
      const reason = last.slice(0, 700);
      attempt.note = reason;
      if(receiptNeeded) block(item,reason+" "+receiptWarning,now);
      else retryItem(op, item, reason, now, false);
      return;
    }
    if (
      !/^Approved:\s+.{12,}$/i.test(last) ||
      verifyReport(last.replace(/^Approved:/i, "Checked:"), items,observed)
    ) {
      fail("Reviewer did not provide conclusive evidence.", true, true);
      return;
    }
    item.proof = last.slice(0, 700);
  } else {
    const issue = verifyReport(text, items,observed);
    if (issue) {
      fail(issue, false, !item.output && !/^Blocked:/im.test(text));
      return;
    }
    if (item.output) {
      const evidence = yield* Effect.promise(() =>
        fileEvidence(op.root, [item.output.normalize("NFC")], items),
      );
      if (evidence.missing.length || !recorded(current) || current === item.baseline) {
        fail(
          "Output missing, unchanged or not recorded by the worker. Inspect the result.",
          false,
          false,
        );
        return;
      }
      item.baseline = current;
    }
    item.answer = text.length > 2400 ? text.slice(0, 1650) + "\n…\n" + text.slice(-700) : text;
    if (op.spec.reviewer) {
      item.note = "";
      item.phase = op.stopped ? "stopped" : "review";
      item.next = 0;
      return;
    }
  }
  item.phase = "done";
  item.ended = now;
  item.note = "";
});
const serialize = (op: Operation) => JSON.stringify(op);
export const advanceOperation = Effect.fn("operation.advance")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  op: Operation,
  now: number,
  members: Member[],
) {
  const before = serialize(op);
  const project = yield* deps.projects.getShell(ProjectId.make(op.spec.project));
  const available =
    project._tag === "Some" && !project.value.archivedAt && project.value.workspaceRoot === op.root;
  op.hold = !available
    ? "The project moved or is archived. Restore its original location."
    : ((yield* Effect.promise(() => workspaceHold(op.root, !!op.spec.output))) ?? "");
  if (!op.hold && op.stamp !== (yield* Effect.promise(() => workspaceStamp(op.root))))
    op.hold = "The original checkout changed. Restore it or review the operation.";
  if (!op.hold) {
    for (const row of op.items.filter(running)) {
      yield* readResult(deps, db, op, row, now);
      if (op.stopped && (!running(row) || row.attention) && row.phase !== "done") {
        row.phase = "stopped";
        row.ended = now;
        row.attention = false;
      }
    }
  }
  if (op.providerCheckAt && op.providerCheckAt <= now) delete op.providerCheckAt;
  if (!op.providerCheckAt) delete op.monitoring;
  const ref = op.spec.experience;
  const candidates = op.items
    .filter((i) => !ref || op.expanded || i.index === 0)
    .filter((i) => (i.phase === "review" || i.phase === "queued") && i.next <= now)
    .sort(
      (a, b) =>
        Number(b.phase === "review") - Number(a.phase === "review") ||
        a.next - b.next ||
        a.index - b.index,
    );
  const cap = agentLimit(op.spec.output ? 1 : op.spec.concurrency);
  let slots = cap - op.items.filter(running).length;
  if (!op.hold && !op.providerCheckAt && !op.paused && !op.stopped) {
    if (!cap && candidates.length)
      op.monitoring =
        "Mac capacity is temporarily limited. Orbit will resume when resources recover.";
    else if (!candidates.length && !op.items.some(running)) {
      const retry = op.items.find(
        (i) => (i.phase === "queued" || i.phase === "review") && i.next > now,
      );
      if (retry)
        op.monitoring = retry.attempts.length
          ? "Recovery scheduled. Orbit will recheck the assignment before retrying."
          : "Waiting for an agent or workspace slot. Orbit will check again.";
    }
  }
  if (op.providerCheckAt) slots = 0;
  if (
    !op.paused &&
    !op.stopped &&
    !op.hold &&
    !budget(op, now).hold &&
    slots > 0 &&
    candidates.length
  ) {
    if (!op.items.some(running) && !candidates.some((i) => nextMember(op, i, members)))
      op.hold =
        "No approved agent is available for the next assignment. Check agent status, permissions and profile changes.";
  }
  if (ref && !op.paused && !op.hold && !op.stopped && slots > 0 && candidates.length) {
    if (!(yield* experiences(db, op.spec.project, now, ref, op.spec)).length)
      op.hold =
        "The shared method changed, conflicts with local rules or was withdrawn. Review the evidence and stop this operation before starting a new preview.";
  }
  const limit = budget(op, now).hold;
  if (limit && !op.hold && op.items.some((i) => i.phase === "queued" || i.phase === "review"))
    op.hold = limit;
  if (before !== serialize(op) && !(yield* saveOperation(db, op, now))) return;
  if (
    op.paused ||
    op.stopped ||
    op.hold ||
    budget(op, now).hold ||
    op.items.some(
      (i) => i.attention && (i.note.includes("Launch") || i.note.includes("different turn")),
    )
  )
    return;
  for (const row of candidates) {
    if (slots <= 0) break;
    const agent = nextMember(op, row, members);
    if (!agent) continue;
    const access = yield* Effect.promise(() => workspaceHold(op.root, !!op.spec.output));
    if (access || (yield* Effect.promise(() => workspaceStamp(op.root))) !== op.stamp) {
      op.hold = access || "The original checkout changed. Restore it or review the operation.";
      yield* saveOperation(db, op, now);
      return;
    }
    const current = yield* outputValue(op, row);
    if (current === "unknown" || current !== row.baseline) {
      reportChange(row, current, now);
      yield* saveOperation(db, op, now);
      return;
    }
    if(row.output&&row.sources){
      const map=yield* Effect.promise(()=>projectMap(op.root));
      const inputs=staleInputs(map,row.sources);
      if(map.stamp!==op.stamp||inputs.length){
        row.pending=current;
        block(row,map.unavailable??("Source changed after preview · "+inputs.slice(0,4).join(", ")+". Review before retrying."),now);
        yield* saveOperation(db,op,now);
        return;
      }
    }
    const review = row.phase === "review";
    const failedModel = row.attempts.findLast((a) => a.review === review && a.note)?.model;
    const attempt: Attempt = {
      id: identity(op, row),
      agent: agent.id,
      name: agent.name,
      review,
      started: now,
    };
    const prompt = operationPrompt(op, row, review);
    const estimate=operationBudget(op,review,prompt.length);
    if(estimate.hold){
      op.hold=estimate.hold;
      yield* saveOperation(db,op,now);
      return;
    }
    attempt.reservedTokens=estimate.reservedTokens;
    const phase = row.phase;
    const reserve=Effect.gen(function*(){
      if(row.output&&(yield* claimedByTeam(db,op.spec.project,op.stamp,row.output))){
        row.note="Waiting for another writer on the same output.";
        row.next=now+15000;
        op.monitoring=row.note;
        return (yield* saveOperation(db,op,now))?"waiting":"stale";
      }
      row.phase = review ? "reviewing" : "working";
      row.attempts.push(attempt);
      return (yield* saveOperation(db, op, now))?"ready":"stale";
    });
    const reserved=yield* (row.output?withAssignmentLaunchLock(reserve):reserve);
    if(reserved==="waiting")continue;
    if(reserved!=="ready")return;
    const launch = yield* deps.taskRuns
      .start(
        {
          taskId: attempt.id,
          projectId: ProjectId.make(op.spec.project),
          agentId: agent.id,
          title: TrimmedNonEmptyString.make(
            (op.spec.name + " · " + (review ? "Review " : "") + (row.index + 1) + " · " + row.item)
              .slice(0, 170)
              .trim(),
          ),
          taskBrief: review ? "Independent review" : [op.spec.instruction,op.spec.criteria].join("\n"),
          prompt: TrimmedNonEmptyString.make(
            ("You are " + agent.name + ".\n" + agent.soul + "\n\n" + prompt).trim(),
          ),
          runtimeMode: "approval-required",
          ...(!row.output || review ? { readOnly: true, interactionMode: "plan" as const } : {}),
        },
        {
          workflow: { id: TaskRunId.make("workflow-step:" + attempt.id), checkout: op.root },
          operation: {
            name: agent.name,
            maxRuns: agent.maxRuns,
            ...(failedModel ? { failedModel } : {}),
          },
        },
      )
      .pipe(Effect.result);
    if (launch._tag === "Success") {
      attempt.thread = launch.success.run.threadId;
      row.note = "";
      slots--;
    } else {
      const reason = launch.failure.reason;
      const message = launch.failure.message.slice(0, 450);
      if (
        reason === "concurrency_limit" ||
        reason === "workspace_busy" ||
        reason === "active_run"
      ) {
        row.phase = phase;
        row.attempts.pop();
        row.note = message;
        row.next = now + 15000;
        if (reason === "concurrency_limit" && message.startsWith("Provider limit reached.")) {
          op.monitoring = message;
          op.providerCheckAt = now + 60000;
          row.next = op.providerCheckAt;
          slots = 0;
        } else if (reason === "concurrency_limit")
          members = members.filter((m) => m.id !== agent.id);
        else slots = 0;
      } else if (
        reason === "failed" &&
        /could not be started|could not be saved|could not be recorded|persist fleet/i.test(message)
      ) {
        row.attention = true;
        row.note = "Launch uncertain. Check the original project. Automatic replay is disabled.";
        slots = 0;
      } else {
        attempt.note = message;
        attempt.finished = now;
        attempt.tokens = 0;
        block(row, message, now);
        slots = 0;
      }
    }
    if (!(yield* saveOperation(db, op, now))) return;
  }
});
let nextAudit=0,auditOffset=0;
const refreshBatch=Effect.fn("operations.refreshBatch")(function*(db:DB,now:number){
  if(now<nextAudit)return;
  nextAudit=now+60000;
  const [row]=yield* db<{id:string}>`SELECT m.id FROM mac_operations m JOIN projection_projects p ON p.project_id=m.project
    WHERE m.active=0 AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.workspace_root=json_extract(m.payload,'$.root')
    AND json_extract(m.payload,'$.stopped')=0 AND json_extract(m.payload,'$.items[0].sources') IS NOT NULL
    ORDER BY m.started DESC,m.rowid DESC LIMIT 1 OFFSET ${auditOffset}`;
  auditOffset=row?auditOffset+1:0;
  if(!row)return;
  const op=yield* readOperation(db,row.id);
  if(!op||op.stopped)return;
  const files=auditItems(op);
  if(files.length&&(yield* Effect.promise(()=>auditBatch(op,files,now,true))))yield* saveOperation(db,op,now);
});
export const tickOperations = Effect.fn("operations.tick")(function* (
  deps: WorkflowRunnerDeps,
  db: DB,
  now: number,
) {
  yield* initOperations(db);
  yield* auditExperience(db, now).pipe(
    Effect.catch(() => Effect.logWarning("Shared method review unavailable")),
  );
  const ids = yield* db<{
    id: string;
  }>`SELECT id FROM mac_operations WHERE active=1 ORDER BY started`;
  if (!ids.length) return yield* refreshBatch(db,now).pipe(Effect.ignoreCause());
  const members = yield* Effect.try({ try: roster, catch: () => "Cannot read operation agents" });
  for (const { id } of ids) {
    yield* Effect.gen(function* () {
      const op = yield* readOperation(db, id);
      if (op) yield* advanceOperation(deps, db, op, now, members);
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("Could not reconcile operation", { id, cause })),
    );
  }
});
