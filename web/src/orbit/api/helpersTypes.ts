// Types of the Agents and Board pages that the base types do not hold.
import type { Id, IsoTime, TaskState } from "./types";

export interface SoulVersion {
  readonly version: number;
  readonly savedAt: IsoTime;
  readonly text: string;
}

/** Usage of one agent today. */
export interface AgentUsage {
  readonly tokensToday: number;
  readonly tasksDoneToday: number;
  readonly openJobs: number;
}

export type TaskRunLane = Exclude<TaskState, "queued">;

export type TaskEventKind = "log" | "note" | "state";
export interface TaskEvent {
  readonly id: Id;
  readonly at: IsoTime;
  readonly kind: TaskEventKind;
  readonly text: string;
}

/** A file snapshot taken before an edit. Undo restores it. */
export interface Checkpoint {
  readonly id: Id;
  readonly path: string;
  readonly at: IsoTime;
  readonly undone: boolean;
}

export interface TaskDetail {
  readonly taskId: Id;
  /** The agent's final report, or null while there is none. */
  readonly report: string | null;
  readonly events: ReadonlyArray<TaskEvent>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
}

/** The extra calls of the Agents and Board pages. Every call rejects for an unknown id. */
export interface HelpersApi {
  soulVersions(agentId: Id): Promise<ReadonlyArray<SoulVersion>>;
  /** Saves the soul as a new version. Rejects when nothing changed. */
  saveSoul(agentId: Id, input: { readonly text: string }): Promise<SoulVersion>;
  setPaused(agentId: Id, paused: boolean): Promise<void>;
  setReportsTo(agentId: Id, managerId: Id | null): Promise<void>;
  usage(agentId: Id): Promise<AgentUsage>;
  taskDetail(taskId: Id): Promise<TaskDetail>;
  /** Moves a task to a lane. Rejects for a move the rules do not allow. */
  moveTask(taskId: Id, to: TaskState): Promise<void>;
  moveTaskFromRun(taskId: Id, lane: TaskRunLane, runStartedAtMs?: number): Promise<void>;
  addNote(taskId: Id, text: string): Promise<void>;
  undoCheckpoint(taskId: Id, checkpointId: Id): Promise<void>;
}
