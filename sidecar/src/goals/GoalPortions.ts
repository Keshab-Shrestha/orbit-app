import type { Goal, GoalPortion } from "@orbit/contracts";

// ADR-134 (G3). Pure rules for a goal: what a split must look like, and what `agent run` may do. No I/O.

/** The most portions in one split. */
export const MAX_PORTIONS = 12;
/** A portion that a run is starting for. It becomes the task id of the run, or null again when the start fails. */
export const RESERVED = "reserved";

export interface ListedAgent {
  readonly id: string;
  readonly name: string;
}

export interface SplitPortionInput {
  readonly agent?: string | undefined;
  readonly title?: string | undefined;
  readonly instructions?: string | undefined;
  /** The tool accepts 1-based references to earlier portions, so a split cannot contain cycles. */
  readonly outputs?: ReadonlyArray<string> | undefined;
  readonly criteria?: ReadonlyArray<string> | undefined;
  readonly consultation?: "advice" | "design" | undefined;
  readonly correctOnce?: boolean | undefined;
  readonly reviewRole?: "review" | "after-review" | undefined;
  readonly dependsOn?: ReadonlyArray<number> | undefined;
  /** ADR-186. How the worker proves this part. */
  readonly proof?: { readonly kind: "pictures" | "check" | "file" | "answer"; readonly how: string } | undefined;
}

export function coordinatedSplit(work:SplitPortionInput, designer?:string, reviewer?:string):SplitPortionInput[] {
  const brief=[work.instructions, ...(work.criteria??[]), ...(work.outputs??[])].filter(Boolean).join("\n");
  return [
    {agent:designer,title:"Design · "+work.title,instructions:"Design a concrete approach, assumptions and verification plan for this assignment.\n"+brief,consultation:"design"},
    {...work,dependsOn:[1]},
    {agent:reviewer,title:"Review · "+work.title,instructions:"Review the implementation against the requirements and the proposed design. Report concrete defects with evidence.\n"+brief,dependsOn:[1,2],reviewRole:"review",correctOnce:true},
  ];
}

export type SplitCheck =
  | { readonly ok: true; readonly portions: ReadonlyArray<GoalPortion> }
  | { readonly ok: false; readonly text: string };

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The agents of a hub `list` reply, or null when the reply has none. */
export const listedAgents = (reply: Readonly<Record<string, unknown>>): ReadonlyArray<ListedAgent> | null => {
  if (!Array.isArray(reply.agents)) return null;
  return reply.agents.flatMap((row): ListedAgent[] => {
    const id = str((row as Record<string, unknown> | null)?.id);
    return id === "" ? [] : [{ id, name: str((row as Record<string, unknown>).name) }];
  });
};

/** An agent by id, else by name without regard to case. Null when none matches. */
export const resolveAgent = (agents: ReadonlyArray<ListedAgent>, query: string): ListedAgent | null => {
  const wanted = query.trim();
  if (wanted === "") return null;
  const lower = wanted.toLowerCase();
  const exact = agents.find(a => a.id === wanted);
  if (exact) return exact;
  // A mention is a single roster selection. A renamed or removed entry must be reviewed.
  const mention = wanted.match(/^@(.+) \[([^\[\]]+)\]$/u);
  if (mention) return agents.find(agent=>agent.id===mention[2] && agent.name.trim()===mention[1]?.trim())??null;
  const byName = agents.filter(a => a.name.trim().toLowerCase() === lower);
  return byName.length === 1 ? byName[0]! : null;
};

/** The portions of a split, or the words that say what is wrong. One bad portion refuses the whole split. */
export const validateSplit = (raw: ReadonlyArray<SplitPortionInput> | undefined, agents: ReadonlyArray<ListedAgent>, needsProof = false): SplitCheck => {
  if (raw === undefined || raw.length === 0) return { ok: false, text: "split needs at least one portion (agent, title, instructions)." };
  if (raw.length > MAX_PORTIONS) return { ok: false, text: `split takes at most ${MAX_PORTIONS} portions.` };
  const portions: GoalPortion[] = [];
  for (const [index, row] of raw.entries()) {
    const n = index + 1;
    const title = (row.title ?? "").trim();
    if (title === "") return { ok: false, text: `Portion ${n} needs a title.` };
    const agent = resolveAgent(agents, row.agent ?? "");
    if (agent === null) return { ok: false, text: `Portion ${n}: no agent "${row.agent ?? ""}". Use a name or an id from the list.` };
    const dependencies = row.dependsOn ?? [];
    if (new Set(dependencies).size !== dependencies.length || dependencies.some((id) => !Number.isInteger(id) || id < 1 || id >= n)) {
      return { ok: false, text: `Portion ${n}: dependsOn must list distinct earlier portion numbers, starting at 1.` };
    }
    const inputs = dependencies.map(id=>portions[id-1]!);
    if(row.reviewRole==="review" && (!inputs.length || inputs.some(item=>item.agentId===agent.id || item.reviewRole==="review"))) {
      return {ok:false,text:"An independent review must depend on work from another agent."};
    }
    if(row.reviewRole==="after-review" && !inputs.some(item=>item.reviewRole==="review")){
      return {ok:false,text:"A gated action needs an independent review in dependsOn."};
    }
    const outputs = (row.outputs ?? []).map(p=>p.trim().normalize("NFC").replace(/^\.\//,""));
    const criteria = [...new Set((row.criteria ?? []).map(c=>c.trim()))];
    if (outputs.length > 100 || criteria.length > 24 || criteria.some(c=>!c || c.length>500))
      return {ok:false,text:"Supply up to 100 concrete output paths and 24 short acceptance criteria per assignment."};
    if (outputs.length && row.reviewRole === "review") return {ok:false,text:"Independent review must be read-only."};
    if(row.consultation && (outputs.length || row.reviewRole || row.correctOnce))
      return {ok:false,text:"Consultations must be separate, read-only assignments."};
    const writers=dependencies.filter(i=>portions[i-1]?.outputs?.length && !portions[i-1]?.reviewRole);
    if(row.correctOnce && (row.reviewRole!=="review" || writers.length!==1))
      return {ok:false,text:"A correction needs one independent review and exactly one original file writer."};
    const how = row.proof?.how.trim().replace(/\s+/gu, " ") ?? "";
    // A review and a consultation answer in words. Their result is the proof.
    if (needsProof && !how && !row.reviewRole && !row.consultation)
      return { ok: false, text: `Portion ${n} needs proof {kind, how}. Kinds: pictures for a page or a design, check for code, file for text or research, answer for a question.` };
    const paths = new Set<string>();
    for (const path of outputs) {
      if (path.length>400 || /[\\:*?\[\]\x00-\x1f]/.test(path) || path.split("/").some(s=>!s || s==="." || s===".." || s.toLowerCase()===".git"))
        return {ok:false,text:"Supply concrete relative output files inside the project."};
      const key=path.toLowerCase();
      if (paths.has(key)) return {ok:false,text:"An output was listed twice in portion "+n+"."};
      paths.add(key);
      const owner=portions.findLastIndex(p=>p.outputs?.some(other=>other.toLowerCase()===key));
      if (owner>=0 && !dependencies.includes(owner+1))
        return {ok:false,text:"Portions "+(owner+1)+" and "+n+" target the same file. Combine them or add an explicit dependency."};
    }
    portions.push({ ...(how ? { proof: { kind: row.proof!.kind, how } } : {}), ...(row.consultation?{consultation:row.consultation}:{}),
      ...(row.correctOnce?{correctionOwner:writers[0]!-1}:{}), ...(outputs.length ? {outputs} : {}), ...(criteria.length ? {criteria} : {}), ...(row.reviewRole ? {reviewRole:row.reviewRole} : {}), ...(dependencies.length ? { dependsOn: dependencies.map((id) => id - 1) } : {}), agentId: agent.id, agentName: agent.name, title, instructions: (row.instructions ?? "").trim(), startedTaskId: null });
  }
  return { ok: true, portions };
};

/** The index of the first unused portion of this agent, or -1. */
export const pickPortion = (portions: ReadonlyArray<GoalPortion>, agentId: string): number =>
  portions.findIndex((p) => p.startedTaskId === null && p.agentId === agentId);

export type GateDecision =
  | { readonly kind: "free" }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "use"; readonly index: number };

/** What `agent run` may do from a thread whose task has this goal (null: no goal, so the thread is free). `agentId` is null when it is not known yet. */
export const decideGate = (goal: Pick<Goal, "status" | "portions"> | null, agentId: string | null): GateDecision => {
  if (goal === null) return { kind: "free" };
  if (goal.status === "approved" && goal.portions.some((p) => p.assignmentId)) {
    return { kind: "refused", text: "Orbit schedules these assignments automatically. Follow the results in this goal." };
  }
  switch (goal.status) {
    case "planning":
      return { kind: "refused", text: "Wait for the owner to approve the split. Propose a split first with action split." };
    case "proposed": {
      const index = goal.portions.findIndex((p) => p.approved && p.startedTaskId === null && p.agentId === agentId);
      if (index >= 0) return { kind: "use", index };
      return { kind: "refused", text: "Wait for the owner to approve the split." };
    }
    case "stopped":
      return { kind: "refused", text: "The owner stopped this goal." };
    case "approved": {
      const index = agentId === null ? -1 : pickPortion(goal.portions, agentId);
      return index < 0
        ? { kind: "refused", text: "No portion of the approved split is left for this agent." }
        : { kind: "use", index };
    }
  }
};

/**
 * ADR-176. What the raw `delegate_task` tool may do from a thread whose task is this goal. It names no agent, so the portion rules of `agent run` do
 * not apply. But nothing may start before the owner approves the split, or after the owner stops the goal. Returns the words of the refusal, or null
 * when the call may go on (no goal, or an approved goal).
 */
export const delegateRefusal = (goal: Pick<Goal, "status" | "portions"> | null): string | null => {
  if (goal === null || (goal.status === "approved" && !goal.portions.some((p) => p.assignmentId))) return null;
  const gate = decideGate(goal, null);
  return gate.kind === "refused" ? gate.text : null;
};

/** The message that wakes the manager after the owner approved. */
export const approvedText = (portions: ReadonlyArray<GoalPortion>): string =>
  "The owner approved your split. Call agent run for each portion now:\n" +
  portions.map((p, i) => `${i + 1}. ${p.agentName}: ${p.title}`).join("\n") +
  "\nTheir answers come back to this thread by themselves. Wait until every portion has answered, then combine the answers into one answer.";

/** The message that wakes the manager after the owner rejected the split. */
export const rejectedText = (reason: string | undefined): string => {
  const why = (reason ?? "").trim();
  return `The owner rejected the split.${why === "" ? "" : ` ${/[.!?]$/.test(why) ? why : `${why}.`}`} Propose a new split with action split.`;
};

// Recheck against the dispatched identities, including replacements and roster copies.
export function reviewBlock(assignment:GoalPortion,inputs:readonly GoalPortion[]) {
  if(assignment.reviewRole==="review"){
    const authors = new Set(inputs.flatMap(row=>[row.agentId,row.sourceAgentId,...(row.previousAssignments??[]).map(a=>a.agentId)].filter(Boolean)));
    if(!inputs.length || authors.has(assignment.agentId) || (assignment.sourceAgentId && authors.has(assignment.sourceAgentId)))
      return "A different agent must review this work.";
  }
  if(assignment.reviewRole==="after-review" && !inputs.some(row=>row.reviewRole==="review" && row.dispatchState==="completed" && reviewPassed(row.result)))
    return "Independent review is missing or unresolved. Check the review before continuing.";
  return null;
}
export const reviewPassed=(result?:string|null)=>/^Review passed[.:]?\r?\n\s*\S/i.test(result?.trim()??"");
