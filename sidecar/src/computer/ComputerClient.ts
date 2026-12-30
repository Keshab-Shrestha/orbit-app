// @effect-diagnostics nodeBuiltinImport:off -- A Unix socket client; the hub speaks plain JSON lines.
import type { SuggestionSource } from "@orbit/contracts";
import * as Crypto from "node:crypto";
import * as Net from "node:net";

import { computerConfig } from "./ComputerEnv.ts";

/** PROTOCOL.md: one JSON object per line, one command at a time, a hello with the token first. */
export interface AgentProposalWorker {
  readonly name: string;
  readonly role: string;
  readonly soul?: string | undefined;
}

export type ComputerCommand =
  | { readonly cmd: "status" }
  | { readonly cmd: "planner_resolve"; readonly app: string }
  | {
      readonly cmd: "start";
      readonly session_id: string;
      readonly goal: string;
      readonly apps: ReadonlyArray<string>;
      /** The Orbit chat (thread) of the caller, from the MCP credential. Never from model text (ADR-055). */
      readonly chat_id?: string;
    }
  // `tainted` is a hint that can only raise suspicion in the hub (`mark_tainted`): typing asks the owner again. It never lowers anything (ADR-175).
  | { readonly cmd: "reflex"; readonly session_id: string; readonly screen_guard: boolean }
  | { readonly cmd: "block_shortcuts"; readonly session_id: string }
  | { readonly cmd: "do"; readonly session_id: string; readonly action: unknown; readonly tainted?: boolean; readonly guard_off?: boolean }
  | { readonly cmd: "halt"; readonly session_id: string }
  /** ADR-076: list, read, create or update an app (applies at once) or propose its removal (waits for the owner). Not computer control. */
  | {
      readonly cmd: "app";
      readonly op: "list" | "read" | "create" | "update" | "remove";
      readonly id?: string;
      readonly name?: string;
      readonly description?: string;
      readonly html?: string;
      readonly can_ask?: boolean;
    }
  /** ADR-085: propose one memory. It becomes an open suggestion that the owner accepts or denies on the Memory page. Not computer control. */
  | {
      readonly cmd: "remember";
      readonly text: string;
      readonly source?: string;
      readonly source_ref?: SuggestionSource;
    }
  /** ADR-102: save one reply draft. It waits for the owner on the Replies page and sends nothing. Not computer control. */
  | {
      readonly cmd: "reply_draft";
      readonly channel: string;
      readonly from?: string;
      readonly message: string;
      readonly text: string;
      readonly source_ref?: string;
    }
  | { readonly cmd: "agent_run_skills"; readonly agent_id: string; readonly task?:string }
  /** ADR-082: list the agents or make a queued task for one of them. The sidecar then starts the run. Not computer control. */
  | {
      readonly cmd: "agent";
      readonly op: "list" | "task" | "goal" | "propose" | "capacity" | "skill";
      readonly agent?: string;
      /** Owner-approved capacity limit per agent, op capacity: the task whose agent is asked about. */
      readonly taskId?: string;
      readonly title?: string;
      readonly detail?: string;
      /** ADR-146, op propose: a new agent that waits for the owner to approve it on the Crew page. */
      readonly name?: string;
      readonly role?: string;
      readonly soul?: string;
      readonly reportsTo?: string;
      readonly tier?: "manager" | "agent";
      readonly department?: string;
      readonly worker?: AgentProposalWorker;
      /** G1: the task of the calling run. The hub makes it the parent of the new task, if it still exists. */
      readonly parent_task_id?: string;
      /** Internal assignment identity and trusted project context, supplied by the sidecar. */
      readonly assignment_key?: string;
      readonly project_root?: string;
      readonly active_agent_ids?: ReadonlyArray<string>;
      /** ADR-181 (S5, S5b). The handler sets this when the caller is a chat of the owner, which acts as the CEO. For op skill, `name`, `role` and `soul` are the name, the description and the text of the skill. */
      readonly ceo?: boolean;
    }
  /** The Improver: review how agents did, read a soul or an own skill, edit it. The hub decides applied, proposed or refused. Not computer control. */
  | {
      readonly cmd: "improve";
      readonly op: "review" | "read" | "edit";
      readonly kind?: "soul" | "skill";
      readonly target?: string;
      /** op edit: the FULL new text. */
      readonly text?: string;
      readonly why?: string;
      readonly evidence?: ReadonlyArray<string>;
      /** op edit: the task of the calling run. The hub resolves its agent to refuse a self edit. */
      readonly caller_task_id?: string;
      readonly source_ref?: SuggestionSource;
    }
  /** List enabled & trusted MCP plugins so agent sessions can attach external MCP servers. */
  | {
      readonly cmd: "plugin";
      readonly op: "list";
    }
  /** Read/advance workflows and step tasks so the sidecar can run workflows headlessly. */
  | {
      readonly cmd: "workflow";
      readonly op: "list" | "queue" | "bind_checkout" | "ensure_step" | "inbox_task" | "finish_verified" | "task_done_at" | "move_task" | "recall" | "finish" | "schedule_miss" | "schedule_checked";
      readonly workflow_id?: string;
      readonly occurrence?: string;
      readonly run_id?: string;
      readonly checkout?: string;
      readonly step?: number;
      readonly task_id?: string;
      readonly title?: string;
      readonly detail?: string;
      readonly agent_id?: string;
      readonly labels?: ReadonlyArray<string>;
      readonly lane?: "queued" | "working" | "waiting" | "done" | "failed";
      readonly note?: string;
      readonly at_ms?: number;
    };

export type ComputerReply = Readonly<Record<string, unknown>>;

export type ComputerOutcome =
  | { readonly kind: "reply"; readonly reply: ComputerReply }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason };

export type UnavailableReason = "not_configured" | "connect_failed" | "timeout" | "closed" | "bad_reply";

/** Reply of `agent capacity`: the agent of a task, its run limit, and all its non-terminal tasks. `agentId` null means no limit. */
export interface AgentCapacity {
  readonly agentId: string | null;
  readonly agentName: string | null;
  readonly maxRuns: number;
  readonly taskIds: ReadonlyArray<string>;
}

/** Asks the hub for the capacity of the agent of a task. Null when the hub is unavailable or the reply is malformed. */
export const readAgentCapacity = async (taskId: string): Promise<AgentCapacity | null> => {
  const outcome = await sendComputerCommand({ cmd: "agent", op: "capacity", taskId });
  if (outcome.kind !== "reply" || outcome.reply.ok !== true) return null;
  const { agentId, agentName, maxRuns, taskIds } = outcome.reply;
  if (agentId !== null && typeof agentId !== "string") return null;
  if (typeof maxRuns !== "number" || !Number.isInteger(maxRuns) || !Array.isArray(taskIds)) return null;
  return {
    agentId,
    agentName: typeof agentName === "string" && agentName !== "" ? agentName : null,
    maxRuns,
    taskIds: taskIds.filter((id): id is string => typeof id === "string"),
  };
};

export interface AgentRunSkills {
  readonly inactive:number;
  readonly skills: ReadonlyArray<{ readonly id: string; readonly name: string; readonly body: string }>;
  readonly omitted: number;
}

export const readAgentRunSkills = async (agentId: string, task?:string): Promise<AgentRunSkills | null> => {
  const outcome = await sendComputerCommand({ cmd: "agent_run_skills", agent_id: agentId, ...(task?{task:task.slice(0,8000)}:{}) });
  if (outcome.kind !== "reply" || outcome.reply.ok !== true) return null;
  const { skills, omitted } = outcome.reply;
  if (!Array.isArray(skills) || typeof omitted !== "number" || !Number.isInteger(omitted) || omitted < 0) return null;
  if (!skills.every((skill) => skill && typeof skill.id === "string" && typeof skill.name === "string" && typeof skill.body === "string")) return null;
  return { skills, omitted, inactive: typeof outcome.reply.inactive==="number"?outcome.reply.inactive:0 };
};

/** `status` and `halt` answer at once. */
export const READ_TIMEOUT_MS = 35_000;
/** `start` and `do` may wait 60 s for the owner's card. */
export const OWNER_WAIT_TIMEOUT_MS = 70_000;
export const STATUS_CACHE_MS = 5_000;
const MAX_REPLY_BYTES = 1_048_576;
const CONNECT_TIMEOUT_MS = 5_000;

const timeoutFor = (command: ComputerCommand): number =>
  command.cmd === "start" || command.cmd === "do" || command.cmd === "reflex" ? OWNER_WAIT_TIMEOUT_MS : READ_TIMEOUT_MS;

/** Reads one `\n`-ended JSON line from the socket, or says why it could not. */
const readLine = (
  socket: Net.Socket,
  state: { buffer: string },
  timeoutMs: number,
): Promise<{ readonly line: string } | { readonly reason: UnavailableReason }> =>
  new Promise((resolve) => {
    let settled = false;
    const finish = (value: { readonly line: string } | { readonly reason: UnavailableReason }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("close", onClose);
      socket.off("error", onClose);
      resolve(value);
    };
    const take = () => {
      const end = state.buffer.indexOf("\n");
      if (end < 0) return state.buffer.length > MAX_REPLY_BYTES ? finish({ reason: "bad_reply" }) : false;
      const line = state.buffer.slice(0, end);
      state.buffer = state.buffer.slice(end + 1);
      finish({ line });
      return true;
    };
    const onData = (chunk: Buffer) => {
      state.buffer += chunk.toString("utf8");
      take();
    };
    const onClose = () => finish({ reason: "closed" });
    // @effect-diagnostics-next-line globalTimers:off -- A socket read deadline, outside any Effect fiber.
    const timer = setTimeout(() => finish({ reason: "timeout" }), timeoutMs);
    socket.on("data", onData);
    socket.on("close", onClose);
    socket.on("error", onClose);
    take();
  });

const parseObject = (line: string): ComputerReply | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as ComputerReply)
      : undefined;
  } catch {
    return undefined;
  }
};

const connect = (socketPath: string): Promise<Net.Socket | undefined> =>
  new Promise((resolve) => {
    const socket = Net.createConnection(socketPath);
    // @effect-diagnostics-next-line globalTimers:off -- A socket connect deadline, outside any Effect fiber.
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, CONNECT_TIMEOUT_MS);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(undefined);
    });
  });

const exchange = async (command: ComputerCommand, signal?: AbortSignal): Promise<ComputerOutcome> => {
  const config = computerConfig();
  if (config === undefined) return { kind: "unavailable", reason: "not_configured" };
  // A new connection for each command, so a dropped connection never needs repair. The session
  // lives in the hub, not on the connection (PROTOCOL.md).
  const socket = await connect(config.socketPath);
  if (socket === undefined) return { kind: "unavailable", reason: "connect_failed" };
  const state = { buffer: "" };
  try {
    socket.write(`${JSON.stringify({ cmd: "hello", token: config.token })}\n`);
    const hello = await readLine(socket, state, READ_TIMEOUT_MS);
    if ("reason" in hello) return { kind: "unavailable", reason: hello.reason };
    const helloReply = parseObject(hello.line);
    if (helloReply === undefined) return { kind: "unavailable", reason: "bad_reply" };
    // BAD_TOKEN and any other refusal of the hello come back as a reply; the caller words it.
    if (helloReply.ok !== true) return { kind: "reply", reply: helloReply };
    if (signal?.aborted) return {kind:"unavailable",reason:"closed"};
    socket.write(`${JSON.stringify(command)}\n`);
    const answer = await readLine(socket, state, timeoutFor(command));
    if ("reason" in answer) return { kind: "unavailable", reason: answer.reason };
    const reply = parseObject(answer.line);
    return reply === undefined
      ? { kind: "unavailable", reason: "bad_reply" }
      : { kind: "reply", reply };
  } finally {
    socket.destroy();
  }
};

// PROTOCOL.md "one command at a time" is per connection, and each command has its own connection.
// Three lanes, each one command at a time: `start`/`do` (may wait 60 s for the owner's card, and
// the hub allows one card), `halt` (must pre-empt a waiting card), and every other command (quick
// reads and proposals). So at most 3 connections are open, inside the hub's limit of 4.
type Lane = "session" | "halt" | "other";
const laneOf = (command: ComputerCommand): Lane =>
  command.cmd === "start" || command.cmd === "do" || command.cmd === "reflex" ? "session" : command.cmd === "halt" ? "halt" : "other";
const lanes: Record<Lane, Promise<unknown>> = {
  session: Promise.resolve(),
  halt: Promise.resolve(),
  other: Promise.resolve(),
};
export const sendComputerCommand = (command: ComputerCommand, signal?: AbortSignal): Promise<ComputerOutcome> => {
  const lane = laneOf(command);
  const run = lanes[lane].then(() => exchange(command, signal));
  lanes[lane] = run.catch(() => undefined);
  return run;
};

// ponytail: one cache for the whole sidecar. A later status that says "off" is seen after 5 s at most;
// the Rust hub is the real gate and refuses with COMPUTER_OFF at once.
let statusCache: { readonly at: number; readonly enabled: boolean } | undefined;

/** True only when the hub says its switch is on. No config, a hello failure or any error means false. */
export const computerEnabled = async (now: () => number = Date.now): Promise<boolean> => {
  if (statusCache !== undefined && now() - statusCache.at < STATUS_CACHE_MS) return statusCache.enabled;
  const outcome = await sendComputerCommand({ cmd: "status" });
  const enabled =
    outcome.kind === "reply" &&
    outcome.reply.ok === true &&
    outcome.reply.cmd === "status" &&
    outcome.reply.enabled === true;
  statusCache = { at: now(), enabled };
  return enabled;
};

/** A session id for `start`: 36 characters of hex and `-`, inside the hub's 64. */
export const newComputerSessionId = (): string => Crypto.randomUUID();

export const resetComputerStatusCacheForTest = (): void => {
  statusCache = undefined;
};
