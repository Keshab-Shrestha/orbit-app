import { GoalError, ThreadId } from "@orbit/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

// ADR-181 (S1). One persistent manager chat for each Orbit Project. A new chat of the same project finds the same manager and never makes a second team.

interface TeamRow {
  readonly project_id: string;
  readonly manager_agent_id: string;
  readonly manager_thread_id: string;
  readonly goal_task_id: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface ProjectTeam {
  readonly projectId: string;
  readonly managerAgentId: string;
  readonly managerThreadId: ThreadId;
  /** The goal of the manager. A new objective reopens it. */
  readonly goalTaskId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RecordTeamInput {
  readonly projectId: string;
  readonly managerAgentId: string;
  readonly managerThreadId: ThreadId;
  readonly goalTaskId: string;
}

interface AgentChatRow {
  readonly project_id: string;
  readonly agent_id: string;
  readonly thread_id: string;
  readonly parent_thread_id: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/** ADR-181 (S2). The chat of an agent in a project. */
export interface AgentChat {
  readonly projectId: string;
  readonly agentId: string;
  readonly threadId: ThreadId;
  /** The chat that delegated the first task of the agent in this project. Its follow-ups return the answer there. */
  readonly parentThreadId: ThreadId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RecordAgentChatInput {
  readonly projectId: string;
  readonly agentId: string;
  readonly threadId: ThreadId;
  readonly parentThreadId: ThreadId;
}

const toAgentChat = (row: AgentChatRow): AgentChat => ({
  projectId: row.project_id,
  agentId: row.agent_id,
  threadId: ThreadId.make(row.thread_id),
  parentThreadId: ThreadId.make(row.parent_thread_id),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toTeam = (row: TeamRow): ProjectTeam => ({
  projectId: row.project_id,
  managerAgentId: row.manager_agent_id,
  managerThreadId: ThreadId.make(row.manager_thread_id),
  goalTaskId: row.goal_task_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class ProjectTeamService extends Context.Service<
  ProjectTeamService,
  {
    readonly get: (projectId: string) => Effect.Effect<ProjectTeam | null, GoalError>;
    /** Saves the manager of a project. A project that has a team keeps it: the saved row is returned and nothing changes. */
    readonly record: (input: RecordTeamInput) => Effect.Effect<ProjectTeam, GoalError>;
    /** Forgets the team of a project, for example when its manager chat is gone. */
    readonly clear: (projectId: string) => Effect.Effect<void, GoalError>;
    /** The chat of an agent in a project, or null. */
    readonly agentChat: (projectId: string, agentId: string) => Effect.Effect<AgentChat | null, GoalError>;
    /** Saves the chat of an agent in a project. An agent that has a chat in the project keeps it: the saved row is returned and nothing changes. */
    readonly recordAgentChat: (input: RecordAgentChatInput) => Effect.Effect<AgentChat, GoalError>;
    /** Forgets the chat of an agent in a project, for example when the chat is gone. */
    readonly clearAgentChat: (projectId: string, agentId: string) => Effect.Effect<void, GoalError>;
  }
>()("orbit/goals/ProjectTeamService") {}

export const layer = Layer.effect(
  ProjectTeamService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const readError = (cause: unknown) => new GoalError({ reason: "failed", message: "The project team could not be read.", cause });
    const writeError = (cause: unknown) => new GoalError({ reason: "failed", message: "The project team could not be saved.", cause });
    const now = DateTime.now.pipe(Effect.map((t) => DateTime.formatIso(DateTime.toUtc(t))));

    const get: ProjectTeamService["Service"]["get"] = Effect.fn("ProjectTeamService.get")(function* (projectId) {
      const rows = yield* sql<TeamRow>`
        SELECT project_id, manager_agent_id, manager_thread_id, goal_task_id, created_at, updated_at
        FROM project_teams WHERE project_id = ${projectId}`.pipe(Effect.mapError(readError));
      return rows[0] === undefined ? null : toTeam(rows[0]);
    });

    const record: ProjectTeamService["Service"]["record"] = Effect.fn("ProjectTeamService.record")(function* (input) {
      const at = yield* now;
      // The key makes this one step: two managers that start together cannot both become the team.
      yield* sql`
        INSERT INTO project_teams (project_id, manager_agent_id, manager_thread_id, goal_task_id, created_at, updated_at)
        VALUES (${input.projectId}, ${input.managerAgentId}, ${input.managerThreadId}, ${input.goalTaskId}, ${at}, ${at})
        ON CONFLICT (project_id) DO NOTHING`.pipe(Effect.mapError(writeError));
      const saved = yield* get(input.projectId);
      return saved ?? (yield* writeError(undefined));
    });

    const clear: ProjectTeamService["Service"]["clear"] = Effect.fn("ProjectTeamService.clear")(function* (projectId) {
      yield* sql`DELETE FROM project_teams WHERE project_id = ${projectId}`.pipe(Effect.mapError(writeError), Effect.asVoid);
    });

    const agentChat: ProjectTeamService["Service"]["agentChat"] = Effect.fn("ProjectTeamService.agentChat")(function* (projectId, agentId) {
      const rows = yield* sql<AgentChatRow>`
        SELECT project_id, agent_id, thread_id, parent_thread_id, created_at, updated_at
        FROM project_agent_threads WHERE project_id = ${projectId} AND agent_id = ${agentId}`.pipe(Effect.mapError(readError));
      return rows[0] === undefined ? null : toAgentChat(rows[0]);
    });

    const recordAgentChat: ProjectTeamService["Service"]["recordAgentChat"] = Effect.fn("ProjectTeamService.recordAgentChat")(function* (input) {
      const at = yield* now;
      yield* sql`
        INSERT INTO project_agent_threads (project_id, agent_id, thread_id, parent_thread_id, created_at, updated_at)
        VALUES (${input.projectId}, ${input.agentId}, ${input.threadId}, ${input.parentThreadId}, ${at}, ${at})
        ON CONFLICT (project_id, agent_id) DO NOTHING`.pipe(Effect.mapError(writeError));
      const saved = yield* agentChat(input.projectId, input.agentId);
      return saved ?? (yield* writeError(undefined));
    });

    const clearAgentChat: ProjectTeamService["Service"]["clearAgentChat"] = Effect.fn("ProjectTeamService.clearAgentChat")(function* (projectId, agentId) {
      yield* sql`DELETE FROM project_agent_threads WHERE project_id = ${projectId} AND agent_id = ${agentId}`.pipe(
        Effect.mapError(writeError),
        Effect.asVoid,
      );
    });

    return ProjectTeamService.of({ get, record, clear, agentChat, recordAgentChat, clearAgentChat });
  }),
);
