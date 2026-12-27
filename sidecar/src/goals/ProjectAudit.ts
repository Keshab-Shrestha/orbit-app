// @effect-diagnostics nodeBuiltinImport:off -- Local checkout evidence only.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, open, realpath } from "node:fs/promises";
import { resolve, relative } from "node:path";
import type { Goal, GoalPortion, ListGoalsInput, OrchestrationV2TurnItem } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import type { TaskRunService } from "../taskRuns/TaskRunService.ts";
import type { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { workspaceHold } from "../background/MacResources.ts";
import { diagnoseFailure } from "../taskRuns/TeamPortionRecovery.ts";
import { projectMap, staleInputs, type ProjectMap } from "./ProjectMap.ts";
import type { OutputSources } from "@orbit/shared/operation";
import { fileEvidence } from "./Execution.ts";

const limit = 16 * 1024 * 1024;
export const recorded = (s?: string) => !!s && /^[a-f0-9]{64}$/.test(s);

async function fingerprint(root: string, name: string, remaining: number, capture?:(data:Buffer)=>void) {
  const path = resolve(root, name);
  if (
    relative(root, path) !== name ||
    name.split("/").some((p) => !p || p === ".." || p.toLowerCase() === ".git")
  )
    return { value: "unknown", bytes: 0 };
  try {
    let parent = root;
    for (const segment of name.split("/").slice(0,-1)) {
      parent = resolve(parent,segment);
      if (!(await lstat(parent)).isDirectory()) return {value:"unknown",bytes:0};
    }
    const info = await lstat(path);
    if (
      !info.isFile() || info.nlink !== 1 ||
      info.size > remaining ||
      info.size > limit ||
      (await realpath(path)).normalize("NFC") !== path.normalize("NFC")
    )
      return { value: "unknown", bytes: 0 };
    if (!info.size) return { value: "empty", bytes: 0 };
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (stat.ino !== info.ino || stat.dev !== info.dev || stat.size !== info.size)
        return { value: "unknown", bytes: 0 };
      const data = Buffer.alloc(info.size);
      const { bytesRead } = await file.read(data, 0, info.size, 0);
      const end = await file.stat();
      if (bytesRead === info.size && end.ctimeMs === info.ctimeMs && end.nlink===1 && end.size === info.size)
        capture?.(data);
      return {
        value:
          bytesRead === info.size && end.mtimeMs === info.mtimeMs && end.size === info.size
            ? createHash("sha256").update(data).digest("hex")
            : "unknown",
        bytes: info.size,
      };
    } finally {
      await file.close();
    }
  } catch (error) {
    return {
      value: (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unknown",
      bytes: 0,
    };
  }
}

export async function evidenceText(checkout:string,name:string,expected:string,remaining:number){
  if(!recorded(expected)||remaining<1)return;
  let data:Buffer|undefined;
  const root=await realpath(checkout).catch(()=>null);
  if(!root)return;
  const item=await fingerprint(root,name,remaining,content=>{data=content;});
  if(item.value!==expected || !data || data.includes(0))return;
  const text=data.toString("utf8");
  if(!text.includes("\uFFFD"))return text;
}

export async function fingerprints(checkout: string | null, names: readonly string[]) {
  const root = checkout && names.length ? await realpath(checkout).catch(() => null) : null;
  let remaining = 64 * 1024 * 1024;
  const results: string[] = [];
  for (const name of names) {
    const item = root ? await fingerprint(root, name, remaining) : { value: "unknown", bytes: 0 };
    results.push(item.value);
    remaining -= item.bytes;
  }
  return results;
}

export async function inspectOutputs(root:string,map:ProjectMap,outputs:readonly {output:string;baseline:string|undefined;sources?:OutputSources|undefined}[]){
  const changed=outputs.map(o=>staleInputs(map,o.sources));
  const wide=map.partial||outputs.some(o=>!o.sources||o.sources.partial||map.incomplete.has(o.output));
  const values=outputs.map(o=>map.entries.get(o.output)?.digest);
  const selected=outputs.flatMap((o,i)=>wide||changed[i]!.length||!recorded(values[i])||values[i]!==o.baseline?[i]:[]);
  for(let start=0;start<selected.length;start+=4){
    const indexes=selected.slice(start,start+4);
    const checked=await fingerprints(root,indexes.map(i=>outputs[i]!.output));
    indexes.forEach((i,n)=>{values[i]=checked[n]});
  }
  return outputs.map((o,i)=>({value:values[i]??"unknown",inputs:changed[i]!,valid:!changed[i]!.length&&recorded(values[i])&&o.baseline===values[i]}));
}

export function invalidOutputs(
  part: GoalPortion,
  values: readonly string[],
  previous?: readonly string[],
) {
  return (part.outputs ?? []).filter(
    (_, i) =>
      !recorded(values[i]) ||
      (previous ? values[i] !== previous[i] : values[i] === part.execution?.baseline?.[i]),
  );
}

export function findingKeys(parts: readonly GoalPortion[], indexes: readonly number[]) {
  return indexes.flatMap((index) => {
    const row = parts[index];
    const tag = "#" + (index + 1);
    const requirements = [
      ...(row?.criteria ?? []).map((text, i) => [tag + ".C" + (i + 1), text] as const),
      ...(row?.outputs ?? []).map((text, i) => [tag + ".F" + (i + 1), text] as const),
    ];
    return requirements.length
      ? requirements
      : [[tag, row?.title ?? "Missing assignment"] as const];
  });
}

export function reviewFindings(result: string, keys: ReturnType<typeof findingKeys>) {
  const findings = new Map<string, string>();
  const distinct = new Set<string>();
  for (const line of result.trim().split(/\r?\n/).slice(1)) {
    const match = /^\s*(#\d+(?:\.[CF]\d+)?)\s*[:–—-]?\s+(.{12,})$/.exec(line);
    if (!match) continue;
    const note = match[2]!.trim().toLowerCase().replace(/\s+/g, " ");
    if (
      note.length < 12 ||
      distinct.has(note) ||
      findings.has(match[1]!) ||
      /\b(?:failed|cannot verify|not verified|unresolved|not checked|not inspected|unable to verify)\b/.test(
        note,
      )
    )
      return false;
    findings.set(match[1]!, note);
    distinct.add(note);
  }
  return keys.length > 0 && keys.every(([key]) => findings.has(key));
}

export function reviewPrompt(keys: ReturnType<typeof findingKeys>) {
  return [
    "For each item below give a separate finding. Start each line with the exact identifier, a space and specific observed evidence. Do not reuse findings. Report limitations instead of passing an unchecked item.",
    ...keys.map(([id, text]) => id + " " + text),
  ].join("\n");
}

export function rescueAdvice(part: GoalPortion, items: readonly OrchestrationV2TurnItem[]) {
  if (
    part.execution?.paused ||
    /stopped|cancelled by/i.test(part.dispatchError ?? "") ||
    items.some((i) => i.type === "run_interrupt_request")
  )
    return "Stopped by owner. Leave paused.";
  if (
    /uncertain|may have taken effect|prior action|receipt/i.test(part.dispatchError ?? "") ||
    items.some(
      (i) =>
        ![
          "user_message",
          "assistant_message",
          "reasoning",
          "checkpoint",
          "system_notice",
          "notification",
          "error",
        ].includes(i.type) &&
        !(
          i.type === "command_execution" &&
          i.status === "completed" &&
          i.input === "Preparing workspace" &&
          i.title === "Workspace ready" &&
          String(i.id).includes("native-item:workspace-preparation%3A")
        ),
    )
  )
    return "Check the destination and any partial work before continuing. Do not repeat a possible action.";
  if (!items.length || part.reviewRole === "after-review")
    return "Insufficient evidence. Check the original chat before deciding.";
  return "No recorded side effects. Review the saved reply and workspace before continuing with the same agent.";
}

export const inspectRecovery = Effect.fn("project.inspect")(function* (
  goal: Goal | null,
  request: NonNullable<ListGoalsInput["inspectAssignment"]>,
  runs: TaskRunService["Service"],
  threads: ThreadManagementService["Service"],
) {
  const part = goal?.portions.find((p) => p.assignmentId === request.assignmentId);
  const assessment=part?.execution?.assessment;
  if(goal?.status==="approved" && goal.goalTaskId===request.goalTaskId && goal.updatedAt===request.revision &&
    part && !part.startedTaskId && assessment && (part.dispatchState==="completed" || part.dispatchState==="needs_attention")){
    const changed=yield* recheck(goal,runs,part.dependsOn??[]);
    return [
      changed ? (typeof changed==="string"?changed:changed.hold) : "Read-only specialist · "+assessment.state,
      [part.agentName,part.execution?.provider,part.execution?.model,part.execution?.finished].filter(Boolean).join(" · "),
      "Evidence "+assessment.packet.slice(0,16),
      ...assessment.sources,
      ...(assessment.previous?.length?["Before correction",...assessment.previous]:[]),
      part.dispatchError ?? part.result,
      ...(part.dispatchError?assessment.findings:[]),
    ].filter(Boolean).join("\n");
  }
  if (
    !goal ||
    goal.goalTaskId !== request.goalTaskId ||
    goal.updatedAt !== request.revision ||
    goal.status !== "approved" ||
    !part?.startedTaskId ||
    (part.dispatchState !== "needs_attention" && part.dispatchState !== "completed")
  )
    return "Assignment changed. Refresh the plan.";
  const {
    runs: [run],
  } = yield* runs.list({ taskId: part.startedTaskId, history: { limit: 1 } });
  const history = run?.history;
  if (
    !run ||
    !history?.available ||
    (part.dispatchState === "completed" && history.status !== "completed") ||
    run.agentId !== part.agentId ||
    run.taskId !== part.startedTaskId ||
    !history.runtimeId ||
    history.runtimeId !== part.lastRunId ||
    !history.runtimeIds.includes(history.runtimeId) ||
    !["completed", "interrupted", "failed", "cancelled"].includes(history.status ?? "")
  )
    return "No matching terminal run. Check the latest chat.";
  const shell = yield* threads.getThreadShell(run.threadId);
  const lead = yield* threads.getThreadShell(goal.managerThreadId);
  if (
    !shell ||
    !lead ||
    lead.deletedAt ||
    lead.archivedAt ||
    shell.deletedAt ||
    shell.archivedAt ||
    shell.latestRunId !== history.runtimeId ||
    shell.projectId !== lead.projectId ||
    shell.projectId !== run.projectId
  )
    return "The original project or chat is unavailable.";
  const records = yield* threads.getThreadRecords(run.threadId, ["turnItems", "checkpoints"], {
    turnItemRunIds: history.runtimeIds,
  });
  const items = records.turnItems.filter((i) => i.runId && history.runtimeIds.includes(i.runId));
  const completed = part.dispatchState==="completed";
  const ready = records.checkpoints?.some(c=>c.status==="ready" && c.runId && history.runtimeIds.includes(c.runId));
  const advice = completed ? (part.execution?.evidence==="reviewed" ? "Independent review recorded." :
      part.execution?.evidence==="checked" ? "Checks passed at return." : "Result returned. Independent verification is not recorded.") :
    history.status === "cancelled" ? "Cancelled. Leave paused." : rescueAdvice(part, items);
  if (!history.checkout) return advice + " No checkout recorded.";
  const hold = yield* Effect.promise(() => workspaceHold(history.checkout!, false));
  if (hold) return hold;
  const permission = yield* Effect.promise(() => access(history.checkout!,constants.R_OK | constants.X_OK |
    (completed || part.reviewRole==="review"?0:constants.W_OK)).then(()=>true,()=>false));
  if (!permission) return "Original checkout is missing or lacks required access. Restore it before continuing.";
  const failure = items.findLast(item=>item.type==="error");
  const diagnosis = failure?.type==="error" ? diagnoseFailure(failure.failure.message) : null;
  const { files } = yield* Effect.promise(() => fileEvidence(history.checkout, [], items));
  const paths = [...new Set([...(part.outputs ?? []), ...files])].slice(0, 100);
  const values = yield* Effect.promise(() => fingerprints(history.checkout, paths));
  return [
    advice,
    "Original checkout is accessible.",
    ...(diagnosis ? [diagnosis==="transient" ? "The recorded failure points to a temporary connection issue." : diagnosis] : []),
    files.length + " recorded file changes",
    ...paths.map((name,i)=>{
      const index=part.outputs?.indexOf(name)??-1;
      const prior=part.execution?.fingerprints?.[index];
      const value=values[i];
      const label = recorded(value) ? recorded(prior) ? prior===value ? "matches checkpoint" : "changed since checkpoint"
        : "present · no saved comparison" : value;
      return name+" · "+label;
    }),
    ...(part.execution?.acceptedChanges??[]).map(name=>"Accepted before start · "+name),
    ready ? "A file checkpoint is recorded. Review the original chat’s revert options. Keep changes to preserve later edits." :
      "No ready file checkpoint for this run. Keep local edits and compare with your backup before restoring.",
  ].join("\n");
});

export const recheck = Effect.fn("project.recheck")(function* (
  goal: Goal,
  runs: TaskRunService["Service"],
  indexes?: readonly number[],
) {
  const needed = new Set(indexes ?? goal.portions.map((_, i) => i));
  for (const i of needed) for (const dep of goal.portions[i]?.dependsOn ?? []) needed.add(dep);
  const seen = new Set<string>();
  const maps=new Map<string,ProjectMap>();
  for (let i = goal.portions.length - 1; i >= 0; i--) {
    const p = goal.portions[i]!;
    if (
      !needed.has(i) ||
      !p.execution?.audit ||
      !p.outputs?.length ||
      p.dispatchState !== "completed"
    )
      continue;
    const paths = p.outputs.filter((name) => !seen.has(name.normalize("NFC").toLowerCase()));
    if (!paths.length) continue;
    for (const path of paths) seen.add(path.normalize("NFC").toLowerCase());
    const issue = "Verification of assignment #" + (i + 1) + " is stale. ";
    if (!p.startedTaskId || !p.execution.fingerprints) return issue + "No checkpoint recorded.";
    const {
      runs: [run],
    } = yield* runs.list({ taskId: p.startedTaskId, history: { limit: 1 } });
    const history = run?.history;
    if (
      !run ||
      run.agentId !== p.agentId ||
      run.taskId !== p.startedTaskId ||
      !history?.available ||
      history.status !== "completed" ||
      !history.checkout ||
      history.runtimeId !== p.lastRunId
    )
      return issue + "The original run or checkout changed.";
    const hold = yield* Effect.promise(() => workspaceHold(history.checkout!, false));
    if (hold) return { hold };
    if(p.execution.sources?.length){
      const folder=history.checkout;
      const map=maps.get(folder)??(yield* Effect.promise(()=>projectMap(folder)));
      maps.set(folder,map);
      if(map.unavailable)return {hold:map.unavailable};
      if(p.execution.outputWorkspace&&p.execution.outputWorkspace!==map.stamp)return issue+"The original checkout changed.";
      const changed=p.execution.sources.filter(s=>paths.includes(s.output)).flatMap(s=>staleInputs(map,s));
      if(changed.length)return issue+"Inspect changed inputs · "+changed.slice(0,5).join(", ");
    }
    const values = yield* Effect.promise(() => fingerprints(history.checkout, paths));
    const bad = paths.filter(
      (name, j) =>
        !recorded(values[j]) || values[j] !== p.execution?.fingerprints?.[p.outputs!.indexOf(name)],
    );
    if (bad.length)
      return (
        issue +
        "Inspect changed or missing output before continuing · " +
        bad.slice(0, 5).join(", ")
      );
  }
  return null;
});
