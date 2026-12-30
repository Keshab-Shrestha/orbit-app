import { specialistIdentity } from "./OrbitIdentity.ts";
import { desktopRouting } from "./SpecialistRouting.ts";
import type { AgentProposalWorker, ComputerOutcome } from "../computer/ComputerClient.ts";

// ADR-082. An agent in a chat can list the Orbit agents and call one to work on a task. These helpers are pure. They build the
// socket command from the tool input, build the first message of the called agent, and word every outcome for the model.

export type AgentAction = "list" | "run" | "split" | "create" | "create_skill";

/** The tiers an agent may be proposed with. A proposal is never the ceo. */
export const AGENT_TIERS = ["manager", "agent"] as const;

export interface AgentInput {
  readonly action: AgentAction;
  readonly agent?: string | undefined;
  /** For create: the one-line role, the soul (one Markdown text), the tier and the department of the new agent. */
  readonly role?: string | undefined;
  readonly soul?: string | undefined;
  readonly tier?: string | undefined;
  readonly department?: string | undefined;
  readonly worker?: AgentProposalWorker | undefined;
  /** For create: the name or id of the agent that the new agent reports to. */
  readonly reportsTo?: string | undefined;
  /** For create_skill (ADR-181, S5b): the name, the one-line description and the text of the new skill. */
  readonly skillName?: string | undefined;
  readonly skillDescription?: string | undefined;
  readonly skillBody?: string | undefined;
  readonly title?: string | undefined;
  readonly instructions?: string | undefined;
  readonly portions?: ReadonlyArray<{ readonly agent?: string | undefined; readonly title?: string | undefined; readonly instructions?: string | undefined }> | undefined;
}

export interface AgentText {
  readonly ok: boolean;
  readonly text: string;
}

export type AgentCommand =
  | { readonly cmd: "agent"; readonly op: "list" }
  | {
      readonly cmd: "agent";
      readonly op: "propose";
      readonly name: string;
      readonly role: string;
      readonly soul?: string;
      readonly reportsTo?: string;
      readonly tier?: "manager" | "agent";
      readonly department?: string;
      readonly worker?: AgentProposalWorker;
      /** ADR-181 (S5). Set by the handler, never by the model: the caller is a chat of the owner, which acts as the CEO. */
      readonly ceo?: boolean;
    }
  | {
      readonly cmd: "agent";
      /** ADR-181 (S5b). The hub reads `name`, `role` and `soul` as the name, the description and the text of the skill. */
      readonly op: "skill";
      readonly name: string;
      readonly role?: string;
      readonly soul: string;
      readonly ceo?: boolean;
    }
  | { readonly cmd: "agent"; readonly op: "task"; readonly agent: string; readonly title: string; readonly detail?: string; readonly parent_task_id?: string };

const need = (what: string): AgentText => ({ ok: false, text: `${what} Fix it and call agent again.` });

/** The socket command for a tool call, or the words that say what is missing. */
export const toAgentCommand = (input: AgentInput): AgentCommand | AgentText => {
  if (input.action === "list") return { cmd: "agent", op: "list" };
  // split does not go to the hub: the handler stores the portions in the sidecar.
  if (input.action === "split") return need("split is not a task command.");
  if (input.action === "create_skill") {
    const name = input.skillName?.trim() ?? "";
    const body = input.skillBody?.trim() ?? "";
    if (name === "") return need('create_skill needs "skillName": the name of the skill.');
    if (body === "") return need('create_skill needs "skillBody": the text of the skill (Markdown: when to use it, and the steps).');
    const description = input.skillDescription?.trim();
    return { cmd: "agent", op: "skill", name, soul: body, ...(description ? { role: description } : {}) };
  }
  if (input.action === "create") {
    const name = input.agent?.trim() ?? "";
    const role = input.role?.trim() ?? "";
    const tier = input.tier?.trim() ?? "";
    if (name === "") return need('create needs "agent": the name of the new agent.');
    if (role === "") return need('create needs a "role": one short line.');
    if (tier !== "" && !(AGENT_TIERS as ReadonlyArray<string>).includes(tier)) return need(`"tier" is one of ${AGENT_TIERS.join(", ")}.`);
    if (input.worker !== undefined && tier !== "manager") return need('A worker can only be included with tier "manager".');
    if (input.worker !== undefined && (input.worker.name.trim() === "" || input.worker.role.trim() === "")) {
      return need("The worker needs both a name and a role.");
    }
    const text = (value: string | undefined) => value?.trim() || undefined;
    const soul = text(input.soul);
    const reportsTo = text(input.reportsTo);
    const department = text(input.department);
    return {
      cmd: "agent",
      op: "propose",
      name,
      role,
      ...(soul ? { soul } : {}),
      ...(reportsTo ? { reportsTo } : {}),
      ...(tier !== "" ? { tier: tier as "manager" | "agent" } : {}),
      ...(department ? { department } : {}),
      ...(input.worker === undefined ? {} : { worker: input.worker }),
    };
  }
  if (input.agent === undefined || input.agent.trim() === "") return need('run needs "agent": a name or an id from the list.');
  if (input.title === undefined || input.title.trim() === "") return need('run needs a "title" for the task.');
  const detail = input.instructions?.trim();
  return { cmd: "agent", op: "task", agent: input.agent, title: input.title, ...(detail ? { detail } : {}) };
};

const UNAVAILABLE: AgentText = {
  ok: false,
  text: "Agents are not available now (the Orbit helper is not connected). Tell the owner. Do not try again.",
};

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The words for a refusal of the helper socket, shared by both actions. */
const refusal = (reply: Readonly<Record<string, unknown>>): AgentText => {
  switch (reply.code) {
    case "BAD_REQUEST":
    case "CONFLICT":
      return { ok: false, text: str(reply.message) };
    case "STORE_UNAVAILABLE":
    case "INTERNAL":
      return { ok: false, text: "The Orbit store failed, so the agent was not called. Tell the owner. Do not try again." };
    default:
      return UNAVAILABLE;
  }
};

interface ListedAgent {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly role?: unknown;
  readonly status?: unknown;
  readonly manager?: unknown;
  readonly reportsTo?: unknown;
  readonly tier?: unknown;
  readonly department?: unknown;
  readonly maxRuns?: unknown;
}

/** How many levels of team `describeAgentList` prints below a top-level agent. */
const LIST_TEAM_DEPTH = 3;

const objectOf = (value: unknown): Readonly<Record<string, unknown>> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : null;

/** ADR-181 (S5b). The answer of `skill`: the CEO made the skill at once. The owner gives it to an agent and can delete it. */
export const describeSkillCreated = (outcome: ComputerOutcome): AgentText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) return refusal(reply);
  const made = objectOf(reply.skill);
  const name = str(made?.name);
  if (name === "") return UNAVAILABLE;
  return {
    ok: true,
    text:
      `Created the skill ${name} (${str(made?.id)}). It exists now but no agent has it: the owner gives a skill to an agent on the Crew page, and can delete it on the Library page. ` +
      "Tell the owner what you made and which agent should have it.",
  };
};

/** The answer of `propose`: the agent is not made yet. The owner approves it on the Crew page (ADR-146). */
export const describeProposed = (outcome: ComputerOutcome): AgentText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) return refusal(reply);
  // ADR-181 (S5). The CEO made the agent at once. It has the defaults only: no tools, folders, browser or skills.
  const created = objectOf(reply.created);
  if (created !== null && str(created.name) !== "") {
    const manager = str(created.reportsToName);
    return {
      ok: true,
      text:
        `Created the agent ${str(created.name)}${str(created.tier) === "manager" ? " (a manager)" : ""}${manager === "" ? "" : `, who reports to ${manager}`}. It exists now. ` +
        "It has no tools, folders, browser or skills: the owner grants them on the Crew page, and can remove the agent there. You may call run for it. Tell the owner what you made.",
    };
  }
  const proposal = objectOf(reply.proposal);
  const name = str(proposal?.name);
  if (name === "") return UNAVAILABLE;
  const worker = str(objectOf(proposal?.worker)?.name);
  if (worker !== "") {
    return { ok: true, text: `Proposed ${name} as manager and ${worker} as their worker. One approval on the Crew page creates both. Tell the owner to review the proposal and end your turn until it is approved.` };
  }
  return {
    ok: true,
    text:
      `Proposed the agent ${name}${str(proposal?.tier) === "manager" ? " (a manager)" : ""}. It does not exist yet: the owner must approve it on the Crew page. ` +
      "Tell the owner to approve it. You cannot use it until then. Do not call run for it now. End your turn.",
  };
};

/** The answer of `list`, in words for the model: an org view, one line "id | name | role" for each agent, with the tier and the department when set. A team is indented under its manager. */
export const describeAgentList = (outcome: ComputerOutcome): AgentText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) return refusal(reply);
  const agents = Array.isArray(reply.agents) ? (reply.agents as ReadonlyArray<ListedAgent>) : [];
  if (agents.length === 0) return { ok: true, text: "Orbit has no agents yet." };
  const ids = new Set(agents.map((a) => str(a.id)));
  const paused = new Set(agents.filter((a) => a.status === "paused").map((a) => str(a.id)));
  // A manager that is missing or paused leaves its reports at the top level.
  const managerOf = (a: ListedAgent): string => {
    const id = str(a.reportsTo) || str(objectOf(a.manager)?.id);
    return id !== "" && id !== str(a.id) && ids.has(id) && !paused.has(id) ? id : "";
  };
  const printed = new Set<string>();
  const lines: string[] = [];
  const print = (a: ListedAgent, depth: number): void => {
    const id = str(a.id);
    if (printed.has(id)) return;
    printed.add(id);
    lines.push(`${"  ".repeat(depth)}${id} | ${str(a.name)} | ${str(a.role)}${str(a.tier) ? ` | ${str(a.tier)}` : ""}${str(a.department) ? ` | ${str(a.department)}` : ""}${typeof a.maxRuns === "number" ? ` | max ${a.maxRuns} runs` : ""}${paused.has(id) ? " | paused" : ""}`);
    if (depth >= LIST_TEAM_DEPTH) return;
    for (const report of agents) if (managerOf(report) === id) print(report, depth + 1);
  };
  for (const a of agents) if (managerOf(a) === "") print(a, 0);
  // Agents in a loop of managers, or deeper than the depth, have no top-level parent: print them flat so none is lost.
  for (const a of agents) print(a, 0);
  return { ok: true, text: `Agents (id | name | role | tier | department). Indented agents report to the one above.\n${lines.join("\n")}` };
};

export interface TeamMember {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

export interface CalledAgent {
  readonly copied?: boolean;
  readonly taskId: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly model: string | null;
  /** The soul: one Markdown text, empty when the agent has none. */
  readonly soul: string;
  /** The agent this one reports to, or null. */
  readonly manager: { readonly id: string; readonly name: string } | null;
  /** The direct reports of this agent. An old hub answers none. */
  readonly team: ReadonlyArray<TeamMember>;
}

/** Override the caller's model id when the called agent has an explicit model preference. */
export const resolveDelegatedModelSelection = <T extends { readonly model: string }>(
  callerModelSelection: T,
  agentModel: string | null | undefined,
): T => {
  const preferred = typeof agentModel === "string" ? agentModel.trim() : "";
  return preferred.length > 0 ? { ...callerModelSelection, model: preferred } : callerModelSelection;
};

/** The answer of the `task` command, or the words for a refusal. */
export const readCalledAgent = (outcome: ComputerOutcome): { readonly ok: true; readonly called: CalledAgent } | AgentText => {
  if (outcome.kind === "unavailable") return UNAVAILABLE;
  const reply = outcome.reply;
  if (reply.ok !== true) return refusal(reply);
  const taskId = str(reply.task_id);
  const agentId = str(reply.agent_id);
  if (taskId === "" || agentId === "") return UNAVAILABLE;
  const soul = str(reply.soul);
  const model = typeof reply.model === "string" && reply.model.trim() !== "" ? reply.model.trim() : null;
  const rawManager = objectOf(reply.manager);
  const manager = rawManager && str(rawManager.name) !== "" ? { id: str(rawManager.id), name: str(rawManager.name) } : null;
  const team = (Array.isArray(reply.team) ? reply.team : []).flatMap((m): TeamMember[] => {
    const row = objectOf(m);
    return row && str(row.name) !== "" ? [{ id: str(row.id), name: str(row.name), role: str(row.role) }] : [];
  });
  return { ok: true, called: { ...(reply.copied === true ? { copied: true } : {}), taskId, agentId, agentName: str(reply.agent_name), model, soul, manager, team } };
};

/** The most teammates the prompt names. The hub sends at most this many. */
const TEAM_PROMPT_MAX = 12;

/** "Your place in the team" (ADR-130). Advice only: the limits of delegation stay in code. Empty when the agent has no manager and no team. */
const teamPlace = (manager: CalledAgent["manager"], team: ReadonlyArray<TeamMember>): string => {
  const lines: string[] = [];
  if (manager) lines.push(`You report to ${manager.name}. Your final answer goes back to the agent that called you by itself.`);
  if (team.length > 0) {
    const names = team.slice(0, TEAM_PROMPT_MAX).map((m) => (m.role ? `${m.name} (${m.role})` : m.name));
    lines.push(
      `Your team: ${names.join(", ")}. Call the agent tool with action split and a list of portions (agent, title, instructions, optional dependsOn). ` +
        "Choose specialists by role. List required earlier portion numbers in dependsOn. After submitting the split, end your turn. " +
        "Orbit starts ready assignments automatically and brings their results back here. " +
        "Wait until every portion has answered, then combine the answers into one answer.",
    );
  } else {
    lines.push("You are a worker. Do the work yourself. Do not split it or pass it on.");
  }
  return lines.length ? `Your place in the team:\n${lines.join("\n")}` : "";
};

/**
 * The first message of the called agent: who it is, how it works, then the task. Empty parts are left out.
 * It is the same text as the Run button builds (`web/src/orbit/helpers/taskRun.ts`), so a run looks the same from either place.
 */
export const agentRunPrompt = (input: {
  readonly agentName: string;
  readonly soul: string | null;
  readonly title: string;
  readonly instructions: string;
  readonly manager?: CalledAgent["manager"] | undefined;
  readonly team?: ReadonlyArray<TeamMember> | undefined;
}): string => {
  const parts: string[] = desktopRouting ? [specialistIdentity] : [];
  if (input.agentName) parts.push(`You are ${input.agentName}.`);
  const soul = input.soul?.trim();
  if (soul) parts.push(soul);
  const place = teamPlace(input.manager ?? null, input.team ?? []);
  if (place) parts.push(place);
  const detail = input.instructions.trim();
  parts.push(`Task: ${input.title.trim()}${detail ? `\n\n${detail}` : ""}`);
  return parts.join("\n\n");
};

/**
 * What the model hears when the run started. The tool never waits for the answer.
 * With a `taskId` the run is a delegated task (ADR-125): its answer comes back to this thread. Without one it is a new thread.
 */
/** ADR-181 (S2). A task that went to the chat that the agent already has in this project. */
export const describeRunContinued = (input: {
  readonly agentName: string;
  readonly title: string;
  readonly threadId: string;
  readonly taskId: string | null;
}): AgentText => ({
  ok: true,
  text:
    input.taskId === null
      ? `Continued. ${input.agentName} keeps its chat for this project (${input.threadId}) and now works on "${input.title}". Its answer may not come back here. ` +
        "To use it, call orbit_thread_wait on that thread, then orbit_thread_read. Do not start the same task twice."
      : `Continued. ${input.agentName} keeps its chat for this project (thread ${input.threadId}) and now works on "${input.title}" (taskId ${input.taskId}). ` +
        "Its answer comes back to this thread automatically and wakes it. To read it early, call task_status with the taskId. " +
        "Keep working or end your turn. Do not start the same task twice.",
});

export const describeRunStarted = (input: {
  readonly agentName: string;
  readonly title: string;
  readonly threadId: string;
  readonly taskId: string | null;
}): AgentText => ({
  ok: true,
  text:
    input.taskId === null
      ? `Started. ${input.agentName} now works on "${input.title}" in its own thread (${input.threadId}). Its answer does not come back here. ` +
        "To use it, call orbit_thread_wait on that thread, then orbit_thread_read. Do not start the same task twice."
      : `Started. ${input.agentName} now works on "${input.title}" (taskId ${input.taskId}, thread ${input.threadId}). ` +
        "Its answer comes back to this thread automatically and wakes it. To read it early, call task_status with the taskId. " +
        "Keep working or end your turn. Do not start the same task twice.",
});
