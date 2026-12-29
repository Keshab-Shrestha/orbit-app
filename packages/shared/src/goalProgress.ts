import { admission, reserveEstimate } from "./spending.ts";
import * as DateTime from "effect/DateTime";
import type { Goal, GoalPortion } from "@orbit/contracts";

/** Starts the reason of a stopped part while its project bot waits to try again. */
export const PROJECT_BOT_RETRY = "Project bot will try again.";
export const botRetrying = (p: GoalPortion) =>
  p.dispatchState === "needs_attention" && !p.execution?.paused && !!p.dispatchError?.startsWith(PROJECT_BOT_RETRY);

export function recoveryGroup(p: GoalPortion) {
  const reason = p.dispatchError ?? "";
  if (
    p.dispatchState !== "needs_attention" ||
    p.execution?.paused ||
    botRetrying(p) ||
    /uncertain|may have taken effect|prior action|receipt|permission|approval|stopped|external action|interrupt|quota|limit reached|denied|refused access|sign in|requested access/i.test(
      reason,
    )
  )
    return null;
  if (reason.startsWith("Workspace conflict · ")) return reason;
  if (
    /^Required (?:tool|skill) [a-z0-9:._+-]+ is (?:unavailable in Orbit’s PATH|not active)\./i.test(
      reason,
    )
  )
    return reason;
  if (/Last completed step: Preparing workspace\.?$/i.test(reason))
    return "Workspace preparation was the last recorded step. Check the shared workspace and provider before retrying.";
  if (/^The project is unavailable$/.test(reason))
    return "Restore access to this project before continuing.";
  return null;
}

export function incidentTitle(detail: string, count: number) {
  if (detail.startsWith("Required skill ")) return count + " assignments need a skill check";
  if (detail.startsWith("Required tool ")) return count + " assignments need a tool check";
  return count + " assignments need a workspace check";
}

export function decisionFor(reason: string) {
  if (reason.startsWith("Workspace conflict · "))
    return "Review the changed files before starting. Keep the current edits.";
  if (reason.startsWith("Unattributed output changes · "))
    return "Compare saved work with the original checkout before retrying.";
  if (/^Required (?:tool|skill) /.test(reason))
    return "Review the prerequisite, then resume only the affected assignments.";
  if (/uncertain|may have taken effect|prior action|receipt|external action/i.test(reason))
    return "Check the destination for partial work. Confirm what succeeded before continuing.";
  if (/access|sign in|credential|authentication|unauthorized/i.test(reason))
    return "Restore access or choose another approved account.";
  if (/quota|credits|limit reached|provider|model|connection/i.test(reason))
    return "Wait for the provider or choose an approved alternative.";
  if (/approval|permission|denied/i.test(reason))
    return "Review the requested permission and approve or decline it.";
  if (/review|check failed|missing output|verification/i.test(reason))
    return "Inspect the evidence and choose what to correct.";
  if (/unavailable|checkout|workspace/i.test(reason))
    return "Confirm the original workspace and assignment are available.";
  return "Review the last attempt and choose whether to resume or reassign.";
}

export function decisionTextFor(p: GoalPortion) {
  const why = p.dispatchError || "The assignment requires review.";
  if (!p.execution) return why;
  const attempts = [
    p.execution.resumed && "Resumed once",
    p.execution.correction && "Correction requested",
    p.previousAssignments?.length && "Reassigned",
  ].filter(Boolean);
  return [
    why,
    attempts.length ? attempts.join(" · ") + "." : "",
    p.execution.decision ?? decisionFor(why),
  ]
    .filter(Boolean)
    .join(" ");
}

export function visibleGoalProgress(
  goal: Goal | null | undefined,
  rows: readonly { id: string }[],
) {
  if (!goal?.portions.length) return null;
  const ids = new Set(rows.map((r) => r.id));
  if (!goal.portions.every((p) => p.assignmentId && ids.has(p.assignmentId))) return null;
  return goalProgress(goal);
}

export function goalProgress(goal: Goal) {
  const parts = goal.portions;
  const invalid = new Set(parts.flatMap((p, i) => (p.execution?.invalidated?.length ? [i] : [])));
  const dependents = new Map<number, number[]>();
  parts.forEach((p, i) => {
    for (const dep of p.dependsOn ?? []) {
      const children = dependents.get(dep);
      if (children) children.push(i);
      else dependents.set(dep, [i]);
    }
    if (
      p.dispatchState === "completed" &&
      p.dependsOn?.some((d) => {
        const dep = parts[d];
        return (
          dep?.dispatchState !== "completed" ||
          !!(
            p.execution?.started &&
            dep.execution?.finished &&
            Date.parse(dep.execution.finished) > Date.parse(p.execution.started)
          )
        );
      })
    )
      invalid.add(i);
  });
  for (const index of invalid) for (const child of dependents.get(index) ?? []) invalid.add(child);
  const reviewed = new Set<number>();
  for (const [index, p] of parts.entries()) {
    const retainedFindings=!!p.execution?.checkedCriteria&&!p.execution.invalidated?.length&&
      p.dependsOn?.every(d=>parts[d]?.dispatchState==="completed"&&
        !(p.execution?.started&&parts[d]?.execution?.finished&&Date.parse(parts[d]!.execution!.finished!)>Date.parse(p.execution.started)));
    if (invalid.has(index)&&!retainedFindings) continue;
    if (
      p.reviewRole !== "review" ||
      p.dispatchState !== "completed" ||
      p.execution?.evidence !== "reviewed"
    )
      continue;
    for (const i of p.dependsOn ?? []) {
      const dep = parts[i];
      if (dep && !invalid.has(i) && dep.dispatchState === "completed" && dep.agentId !== p.agentId) reviewed.add(i);
    }
  }
  const rows = parts.map((p, i) => {
    const done = p.dispatchState === "completed";
    const verified =
      done &&
      !invalid.has(i) &&
      !p.execution?.missing?.length &&
      (!p.execution?.audit ||
        !p.outputs?.length ||
        p.outputs.every((_, n) => /^[a-f0-9]{64}$/.test(p.execution?.fingerprints?.[n] ?? ""))) &&
      (!p.execution?.audit ||
        !p.criteria?.length ||
        reviewed.has(i) ||
        p.execution.evidence === "reviewed") &&
      p.execution?.evidence !== "failed" &&
      (reviewed.has(i) ||
        p.execution?.evidence === "checked" ||
        p.execution?.evidence === "reviewed");
    const recovering =
      p.dispatchState === "running" &&
      !!(
        p.execution?.correction ||
        p.execution?.resumed ||
        p.dispatchError?.startsWith("Waiting for the original provider")
      );
    const blockers = (p.dependsOn ?? []).filter((j) => parts[j]?.dispatchState !== "completed");
    const label =
      invalid.has(i) && done
        ? p.execution?.invalidated?.length
          ? p.execution.staleInputs?.length ? "Source changed or unavailable" : "Output changed or unavailable"
          : "Dependency needs rechecking"
        : done
          ? verified
            ? reviewed.has(i)
              ? "Reviewed"
              : p.reviewRole === "review"
                ? "Review passed"
                : "Checks passed"
            : "Reported only"
          : goal.status === "stopped" || p.execution?.paused
            ? "Stopped"
            : p.dispatchState === "needs_attention"
              ? "Needs you"
              : blockers.length
                ? "Waiting for " + blockers.map((j) => "#" + (j + 1)).join(", ")
                : recovering
                  ? "Recovering"
                  : p.dispatchState === "running"
                    ? "Working"
                    : "Queued";
    return {
      p,
      done,
      verified,
      recovering,
      label,
      invalid: invalid.has(i),
      independentlyReviewed: reviewed.has(i) && verified,
    };
  });
  const total = rows.length;
  const returned = rows.filter((r) => r.done).length;
  const verified = rows.filter((r) => r.verified).length;
  const decisions = rows.filter((r) => r.label === "Needs you").length;
  const groups = rows
    .filter((r) => r.label === "Needs you")
    .map((r) => recoveryGroup(r.p))
    .filter(Boolean);
  const grouped = new Set(groups);
  const actions = decisions - groups.length + grouped.size;
  const deliverables = new Map<
    string,
    { changed: boolean; verified: boolean; retained:boolean; name: string; digest: string }
  >();
  let requirements = 0,
    satisfied = 0;
  for (const [i, row] of rows.entries()) {
    const { p } = row;
    if (p.reviewRole !== "review") {
      requirements += p.criteria?.length ?? 0;
      if (reviewed.has(i) && row.verified) satisfied += p.criteria?.length ?? 0;
    }
    p.outputs?.forEach((name, n) => {
      const digest = p.execution?.fingerprints?.[n] ?? "";
      const changed =
        /^[a-f0-9]{64}$/.test(digest) &&
        digest !== p.execution?.baseline?.[n] &&
        !!p.execution?.files?.includes(name) &&
        !p.execution?.missing?.includes(name);
      deliverables.set(name.normalize("NFC").toLowerCase(), {
        name,
        digest,
        changed: changed && !p.execution?.invalidated?.includes(name),
        verified: changed && row.verified,
        retained: changed && !row.verified && !!p.execution?.rechecked && !!p.execution.sources?.some(s=>s.output===name&&!s.partial) && !p.execution.invalidated?.includes(name) && !p.dependsOn?.some(d=>invalid.has(d)),
      });
    });
  }
  const list = [...deliverables.values()];
  const outputs = {
    total: list.length,
    changed: list.filter((f) => f.changed).length,
    verified: list.filter((f) => f.verified).length,
  };
  const seen = new Set<string>();
  const duplicates = list
    .filter((f) => {
      if (!f.changed) return false;
      if (seen.has(f.digest)) return true;
      seen.add(f.digest);
      return false;
    })
    .map((f) => f.name);
  const passed =
    total > 0 &&
    (!duplicates.length ||
      list.every(
        (f) =>
          !duplicates.includes(f.name) ||
          parts.some((p, i) => reviewed.has(i) && p.outputs?.includes(f.name)),
      )) &&
    verified === total &&
    outputs.verified === outputs.total &&
    satisfied === requirements &&
    goal.status === "approved";
  const audit = passed
    ? "Completion audit passed"
    : returned === total
      ? "Completion audit incomplete"
      : "Work in progress";
  const recovering = rows.filter((r) => r.recovering && r.label === "Recovering").length;
  const files = [...new Set(parts.flatMap((p) => p.execution?.files ?? []))];
  const metered = parts.flatMap((p) => (p.execution?.tokens == null ? [] : [p.execution.tokens]));
  const starts = parts
    .flatMap((p) => (p.execution?.started ? [Date.parse(p.execution.started)] : []))
    .filter(Number.isFinite);
  const ends = parts
    .flatMap((p) => (p.execution?.finished ? [Date.parse(p.execution.finished)] : []))
    .filter(Number.isFinite);
  const duration =
    starts.length === total && ends.length === total && total
      ? Math.max(0, Math.max(...ends) - Math.min(...starts))
      : null;
  const working = rows.filter(
    (r) => r.p.dispatchState === "running" && !r.p.execution?.paused && goal.status === "approved",
  ).length;
  const remaining = total - returned;
  const awaiting = returned - verified;
  const corrections = parts.filter((p) => p.execution?.correction).length;
  const recovered = rows.filter((r) => r.done && r.p.execution?.resumed).length;
  const invalidated = new Set(parts.flatMap((p) => p.execution?.invalidated ?? []));
  const missing = new Set(parts.flatMap((p) => p.execution?.missing ?? []));
  const checklist = list.map((f) => ({
    name: f.name,
    status: f.verified
      ? "Verified"
      : invalidated.has(f.name)
        ? "Recheck required"
        : f.changed
          ? f.retained ? "File evidence retained · review pending" : "Changed · awaiting verification"
          : missing.has(f.name)
            ? "Missing"
            : "No confirmed change",
  }));
  const summary = [
    verified + " of " + total + " verified",
    returned + " returned",
    invalid.size && invalid.size + " affected by changed evidence",
    recovering && recovering + " recovering",
    decisions && decisions + " stopped",
  ]
    .filter(Boolean)
    .join(" · ");
  const usage = [
    duration !== null && Math.ceil(duration / 1000) + "s elapsed",
    metered.length
      ? metered.reduce((a, b) => a + b, 0) +
        " recorded tokens across " +
        metered.length +
        " assignments"
      : "Token usage unavailable",
  ]
    .filter(Boolean)
    .join(" · ");
  const statusLine = [
    summary,
    working + " working",
    remaining + " unfinished",
    awaiting + " returned without current verification",
    outputs.total && outputs.verified + " of " + outputs.total + " outputs verified",
    requirements && satisfied + " of " + requirements + " criteria reviewed",
    audit,
  ]
    .filter(Boolean)
    .join(" · ");
  const report = [
    summary,
    [
      working + " working",
      remaining + " unfinished",
      awaiting + " awaiting verification",
      corrections + " corrections requested",
      recovered + " returned after recovery",
    ].join(" · "),
    parts.some((p) => p.execution?.audit) && audit,
    outputs.total &&
      outputs.changed +
        " of " +
        outputs.total +
        " outputs changed · " +
        outputs.verified +
        " verified",
    requirements && satisfied + " of " + requirements + " criteria independently reviewed",
    duplicates.length && "Identical output content to check · " + duplicates.join(", "),
    ...grouped,
    ...rows.map(({ p, label }, i) =>
      [
        "#" + (i + 1) + " " + p.title,
        p.agentName,
        label,
        p.execution?.model,
        p.execution?.rechecked && "Outputs rechecked " + p.execution.rechecked,
        p.execution?.invalidated?.length &&
          "Evidence no longer current for " + p.execution.invalidated.join(", "),
        p.execution?.staleInputs?.length && "Changed inputs · " + p.execution.staleInputs.join(", "),
        p.execution?.lesson,
        p.execution?.checkpoint && "Checkpoint " + p.execution.checkpoint,
        ...(p.criteria ?? []),
        ...(p.outputs ?? []),
        p.execution?.resumed && "Resumed",
        p.execution?.correction && "Correction requested",
        ...(p.previousAssignments ?? []).map(
          (old) => "Previously " + old.agentName + " (" + old.reason + ")",
        ),
        p.dispatchState === "needs_attention" && !p.execution?.paused && decisionTextFor(p),
        p.execution?.missing?.length && "Missing evidence for " + p.execution.missing.join(", "),
      ]
        .filter(Boolean)
        .join(" · "),
    ),
    files.length ? "Recorded file changes · " + files.join(", ") : "No recorded file changes",
    usage,
    returned > verified &&
      returned -
        verified +
        " returned assignments lack a recorded passing check or independent review.",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    rows,
    statusLine,
    working,
    remaining,
    awaiting,
    corrections,
    recovered,
    checklist,
    invalid: invalid.size,
    total,
    verified,
    returned,
    decisions,
    actions,
    recovering,
    summary,
    usage,
    report,
    files,
    audit,
    passed,
    outputs,
    requirements,
    satisfied,
    duplicates,
  };
}

export const supervisionMarker = "Orbit supervised project";
export const proposalInstruction = "Ask the project manager to plan only. Use project_team open or call agent list and run a manager. Submit one agent split and wait for owner approval. Start with a small read-only feasibility pilot with a concrete finding, no tools that change state and no outputs. Include clear acceptance criteria for every milestone, concrete relative output files for edits, priorities, deadlines and dependencies. Select independent specialists, use automatic routing when appropriate and finish with a read-only review of all work by another agent. Use up to twelve assignments including pilot and review. Do not start other tasks or take external actions.";
export const supervisedPrompt = (objective:string) => [supervisionMarker,objective.trim(),proposalInstruction].join("\n\n");
export function supervisedObjective(text:string) {
  const value=text.trim();
  if(!value.startsWith(supervisionMarker+"\n"))return "";
  return value.slice(supervisionMarker.length).replace(proposalInstruction,"").trim().slice(0,12000);
}
export function supervisedRequest(messages:readonly {creationSource?:string|undefined;role:string;text:string;scheduledTaskId?:unknown;senderThreadId?:unknown}[]){
  const latest=messages.findLast(m=>m.role==="user" && !m.scheduledTaskId && !m.senderThreadId && m.creationSource==="web");
  return latest?supervisedObjective(latest.text):"";
}
function estimate(goal:Goal, part:GoalPortion, characters?:number) {
  const sizes=goal.portions.flatMap(p=>p.execution?.tokens && !p.execution.tokenGap && !!p.reviewRole===!!part.reviewRole ? [p.execution.tokens]:[]);
  return reserveEstimate(characters ?? part.instructions.length + part.title.length, sizes);
}
export function assignmentBudget(goal:Goal, part:GoalPortion, characters?:number) {
  const plan=goal.portions[0]?.supervision;
  if(!plan || !(plan.limits.tokens || plan.limits.dollars))return {hold:"",reserved:undefined};
  const usage=projectUsage(goal);
  const pending=goal.portions.reduce((n,p)=>n+(p.assignmentId===part.assignmentId ? 0 : reservation(goal,p)),0);
  const reserved=estimate(goal,part,characters);
  return {hold:usage.unknown ? "Usage is incomplete. Check assignment usage before continuing." :
    admission(plan.limits,usage.tokens,pending,reserved),reserved};
}
function reservation(goal:Goal,p:GoalPortion) {
  if(p.dispatchState==="running")return p.execution?.reservedTokens ?? estimate(goal,p);
  return p.dispatchState==="queued" ? p.execution?.reservedTokens??0 : 0;
}
export function projectUsage(goal:Goal) {
  const attempted=goal.portions.filter(p=>p.execution?.started || p.execution?.tokens!=null || p.execution?.tokenGap);
  const tokens=attempted.reduce((n,p)=>n+(p.execution?.tokens??0),0);
  const unknown=attempted.filter(p=>p.execution?.tokenGap || (p.execution?.tokens==null && p.dispatchState!=="running")).length;
  const running=goal.portions.filter(p=>p.dispatchState==="running").length;
  const rate=goal.portions[0]?.supervision?.limits.perMillion??0;
  const reserved=goal.portions.reduce((n,p)=>n+reservation(goal,p),0);
  return {tokens,unknown,running,reserved,cost:rate?tokens*rate/1000000:null,attempted:attempted.length};
}
export function supervisionHold(goal:Goal,now:number) {
  const plan=goal.portions[0]?.supervision;
  if(!plan)return "";
  if(goal.status==="stopped")return "Stopped by you";
  if(plan.stage==="proposal")return "Review the plan to authorize one read-only pilot.";
  if(plan.paused)return "Paused by you. Active assignments may finish.";
  const {deadline,tokens,dollars}=plan.limits;
  if(deadline<=now)return "Deadline reached. Review the schedule before continuing.";
  const usage=projectUsage(goal);
  if((tokens||dollars)&&usage.unknown)return "Usage is incomplete. No more assignments can start under these limits.";
  if(tokens && usage.tokens>=tokens)return "Token limit reached. Review the remaining work.";
  if(dollars && usage.cost!==null && usage.cost>=dollars)return "Estimated spend limit reached. Review the remaining work.";
  if(plan.stage==="pilot" && goal.portions[0]?.dispatchState==="completed")return "Review the pilot result before expanding the plan.";
  return "";
}
export function managementReport(goal:Goal,now:number){
  const plan=goal.portions[0]?.supervision;
  if(!plan)return "";
  const audit=goalProgress(goal);
  const usage=projectUsage(goal);
  const finished=goal.portions.every(p=>p.dispatchState==="completed" && p.notified);
  const completed=Math.max(...goal.portions.map(p=>Date.parse(p.execution?.finished??"")||0));
  const end=finished&&completed?completed:goal.status==="stopped"?Date.parse(goal.updatedAt):now;
  const minutes=plan.approvedAt?Math.max(0,Math.ceil((end-plan.approvedAt)/60000)):0;
  const decisions=new Map<string,string[]>();
  const people=new Map<string,{completed:number;total:number;tokens:number}>();
  for(const p of goal.portions){
    const stats=people.get(p.agentId)??{completed:0,total:0,tokens:0};
    stats.total++;
    if(p.dispatchState==="completed")stats.completed++;
    stats.tokens+=p.execution?.tokens??0;
    people.set(p.agentId,stats);
    if(p.dispatchError || p.dispatchState==="needs_attention"){
      const group=recoveryGroup(p) || p.dispatchError || "Review assignment";
      decisions.set(group,[...decisions.get(group)??[],p.title]);
    }
  }
  return [
    plan.objective,
    finished?audit.audit:supervisionHold(goal,now)||audit.statusLine,
    minutes+" min elapsed · "+usage.tokens.toLocaleString()+" recorded assignment tokens · "+(usage.reserved?usage.reserved.toLocaleString()+" reserved · ":"")+(usage.cost===null?"No cost rate":"Estimated $"+usage.cost.toFixed(3)),
    usage.unknown+" assignments with missing usage · "+usage.running+" running · Planning and manager turns excluded",
    ...Array.from(decisions,([key,titles])=>key+" — "+titles.join(", ")),
    audit.report,
    "Assignment performance",
    ...Array.from(people,([id,row])=>goal.portions.find(p=>p.agentId===id)!.agentName+" · "+row.completed+"/"+row.total+" returned · "+row.tokens.toLocaleString()+" recorded tokens"),
    ...goal.portions.flatMap(p=>[
      ...(p.execution?.provider?[p.title+" · "+p.execution.provider+" / "+p.execution.model]:[]),
      ...(p.routingReason?[p.routingReason]:[]),
      ...(p.previousAssignments??[]).map(a=>a.agentName+" → "+p.agentName+" · "+a.reason)
    ]),
    "Owner decisions",
    ...plan.events.map(e=>DateTime.formatIso(DateTime.makeUnsafe(e.at))+" · "+e.text),
    audit.invalid?"Recheck changed inputs and outputs before reusing this plan.":audit.corrections?"Review corrected assignments before repeating this plan.":audit.passed?"Consider saving the verified procedure for future projects.":"Resolve missing evidence before accepting delivery."
  ].filter(Boolean).join("\n");
}
