import type { SuggestionSource } from "@orbit/contracts";
// Domain types of the Orbit pages. Derived from parity/swift.md (sections D to G) and parity/node.md.
// Times are ISO 8601 strings. Ids are opaque strings.

import type { ReplyTone, UsageStats } from "./overviewTypes";

export type Id = string;
export type IsoTime = string;

// ---- Agents (S-090..S-093) ----
export type AgentStatus = "idle" | "working" | "paused" | "failed";
/** Rank in the org chart. At most one agent is the "ceo". */
export type AgentTier = "ceo" | "manager" | "agent";

export interface Agent {
  readonly id: Id;
  readonly name: string;
  readonly role: string;
  readonly status: AgentStatus;
  /** Pinned model name, or null when the agent follows the default. */
  readonly model: string | null;
  readonly reportsTo: Id | null;
  readonly tier: AgentTier;
  /** 1 to 40 characters, or null for no department. */
  readonly department: string | null;
  /** How many task runs of this agent may be active at once: 1 to 10 (default 3). */
  readonly maxRuns: number;
  /** Grows by one on every save of the soul. */
  readonly soulVersion: number;
  /** Markdown: who the agent is, how it works and its rules (0 to 20000 characters). */
  readonly soul: string;
  readonly browser: boolean;
  readonly folderGrants: ReadonlyArray<string>;
  readonly skillIds: ReadonlyArray<Id>;
  /** Who made the agent (ADR-181): the owner, or the CEO agent at once. The owner can remove an agent of the CEO. */
  readonly createdBy: "owner" | "ceo";
}

export interface NewAgent {
  readonly name: string;
  readonly role: string;
  readonly reportsTo?: Id | null;
  readonly tier?: AgentTier;
  readonly department?: string | null;
  readonly maxRuns?: number;
  readonly soul?: string;
}

// ---- Tasks and the Board (S-080..S-089) ----
export type TaskState = "queued" | "running" | "needs-you" | "held" | "done" | "failed";
/** The four lanes of the Flow board. */
export type BoardLane = "needs-you" | "running" | "queued" | "done";

export interface Task {
  readonly id: Id;
  readonly title: string;
  readonly detail: string;
  readonly agentId: Id | null;
  readonly state: TaskState;
  readonly labels: ReadonlyArray<string>;
  readonly planId: Id | null;
  /** The task this one was delegated from. Older servers send nothing: read a missing value as null. */
  readonly parentId: Id | null;
  /** 1 to 5, or null when the owner has not rated the result. */
  readonly rating: number | null;
  /** Why the owner gave that rating: 1 to 500 characters, or null. */
  readonly ratingNote: string | null;
  readonly createdAt: IsoTime;
  readonly updatedAt: IsoTime;
}

export interface NewTask {
  readonly title: string;
  readonly detail?: string;
  readonly agentId?: Id | null;
  readonly labels?: ReadonlyArray<string>;
}

// ---- Automations (S-110, S-111) ----
export type WorkflowTrigger =
  | { readonly kind: "manual" }
  | { readonly kind: "schedule"; readonly every: string }
  | { readonly kind: "event"; readonly name: string };

export interface WorkflowStep {
  readonly id: Id;
  readonly agentId: Id;
  readonly prompt: string;
  /** Ids of the steps that must finish first (ADR-114). Absent: the step before this one. Empty: start at once. */
  readonly dependsOn?: ReadonlyArray<Id>;
}

export interface WorkflowNodePosition {
  readonly x: number;
  readonly y: number;
}

/** A trigger and up to 8 agent steps, laid out on an endless board. */
export interface Workflow {
  readonly execution?: {readonly paused:boolean;readonly pending:number};
  readonly id: Id;
  readonly name: string;
  readonly enabled: boolean;
  readonly trigger: WorkflowTrigger;
  readonly projectId?: string | null;
  readonly steps: ReadonlyArray<WorkflowStep>;
  /** Canvas position per node id. The trigger node uses the id "trigger". */
  readonly layout: Readonly<Record<string, WorkflowNodePosition>>;
  readonly lastRunAt: IsoTime | null;
}
export type NewWorkflow = Pick<Workflow, "name" | "trigger"> &
  Partial<Pick<Workflow, "projectId" | "steps" | "layout">>;

export type RunResult = "ok" | "failed" | "skipped";

/** Availability of the workflow runner. A preview fixture can simulate the run. */
export interface RunnerStatus {
  readonly available: boolean;
  readonly sidecar?: boolean;
}

/** Workflow execution in history, including an active run. */
export interface WorkflowRunRecord {
  readonly executedSteps?: readonly WorkflowStep[];
  readonly stepTasks?: readonly (string|null)[];
  readonly paused?: boolean;
  readonly stepProgress?: readonly {agentId:string; taskId:string|null; dependencies:readonly number[]; cancels:readonly number[]|null}[];
  readonly pendingSteps?: readonly number[];
  readonly cancelledSteps?: readonly number[];
  readonly revision?: number;
  readonly id: Id;
  readonly workflowId: Id;
  readonly startedAt: IsoTime;
  readonly durationMs: number | null;
  readonly result: RunResult | "active";
  readonly taskId?: string | null;
  readonly error?: string | null;
}

/** A prompt an agent runs on a timer. */
export interface Routine {
  readonly id: Id;
  readonly updatedAt?: IsoTime;
  readonly name: string;
  /** Human text of the schedule, for example "Every weekday at 08:30". */
  readonly schedule: string;
  readonly agentId: Id | null;
  readonly prompt: string;
  readonly paused: boolean;
  readonly lastRunAt: IsoTime | null;
  readonly lastResult: RunResult | null;
  readonly nextRunAt: IsoTime | null;
}
export type NewRoutine = Pick<Routine, "name" | "schedule" | "prompt"> & {
  readonly agentId?: Id | null;
};

// ---- Memory (S-102) ----
export interface MemoryFact {
  readonly sourceRef?: SuggestionSource | undefined;
  readonly id: Id;
  readonly kind: "fact" | "episode" | "note";
  readonly text: string;
  /** Where Orbit learned it: a chat title or "you told me". */
  readonly source: string;
  readonly createdAt: IsoTime;
}

// ---- Brain (S-100, S-101) ----
export type BrainNodeKind = "note" | "fact" | "source";
export interface BrainNode {
  readonly id: Id;
  /** What the node is: a note, a kept fact or a document of a source folder. */
  readonly kind: BrainNodeKind;
  readonly title: string;
  readonly body: string;
  readonly updatedAt: IsoTime;
  /** A document only: the source folder it comes from. */
  readonly sourceId?: Id;
  /** A document only: its path inside the source folder, with `/`. */
  readonly path?: string;
  /** A document in a search answer only: the text around the match. */
  readonly snippet?: string;
}
/** A [[link]] from one note to another. An unresolved link points at a note that does not exist yet. */
export interface BrainEdge {
  readonly from: Id;
  readonly to: Id | null;
  readonly targetTitle: string;
  readonly resolved: boolean;
}
export interface BrainSource {
  readonly id: Id;
  readonly path: string;
  /** The owner's consent to read this folder. It starts off. Orbit reads only a folder that is on (ADR-025). */
  readonly enabled: boolean;
  readonly includeDocuments: boolean;
  readonly status: BrainSourceStatus;
  readonly noteCount: number;
  readonly lastSyncAt: IsoTime | null;
  /** Files of the last sync that Orbit did not read (unreadable, too large, not text). Absent in older data. */
  readonly skippedCount?: number;
  /** Why the last sync did not run or stopped. A code, never a path. */
  readonly errorCode?: BrainSourceErrorCode | null;
}
/** Codes the owner sees on a source row. Other codes show a general message. */
export type BrainSourceErrorCode = "path_not_accessible" | "path_too_broad" | (string & {});
/** `idle`: the folder is off, or recorded and not read. */
export type BrainSourceStatus = "idle" | "synced" | "syncing" | "failed" | "missing";
export interface BrainGraph {
  readonly excluded?: readonly string[];
  readonly preserved?: readonly [string,string][];
  readonly nodes: ReadonlyArray<BrainNode>;
  readonly edges: ReadonlyArray<BrainEdge>;
  readonly sources: ReadonlyArray<BrainSource>;
}

export interface RagQueryInput {
  readonly query: string;
  readonly limit?: number;
  readonly includeNeighbors?: boolean;
  readonly kinds?: ReadonlyArray<string>;
  readonly sourceIds?: ReadonlyArray<string>;
  readonly queryEmbedding?: ReadonlyArray<number>;
}
export interface RagEmbeddingInput {
  readonly nodeId: Id;
  readonly model: string;
  readonly vector: ReadonlyArray<number>;
  readonly tokenCount: number;
}
export interface UnembeddedRagNode {
  readonly nodeId: Id;
  readonly kind: string;
  readonly title: string;
  readonly text: string;
  readonly tokenEstimate: number;
}
export interface RagNeighbor {
  readonly id: Id;
  readonly title: string;
  readonly kind: string;
  readonly relation: string;
}
export interface RagHit {
  readonly id: string;
  readonly nodeId: Id;
  readonly kind: string;
  readonly title: string;
  readonly chunk: string;
  readonly score: number;
  readonly bm25Score: number;
  readonly semanticScore: number;
  readonly graphBoost: number;
  readonly matchedTerms: ReadonlyArray<string>;
  readonly source?: string;
  readonly sourceId?: string;
  readonly neighbors: ReadonlyArray<RagNeighbor>;
  readonly updatedAt: IsoTime | number;
}
export interface RagStats {
  readonly totalChunks: number;
  readonly totalNodes: number;
  readonly embeddingCount: number;
  readonly indexedTokens: number;
  readonly elapsedMs: number;
  readonly strategy: string;
}
export interface RagResponse {
  readonly items: ReadonlyArray<RagHit>;
  readonly stats: RagStats;
  readonly contextBlock: string;
}

export interface ScreenControl {
  readonly role: string;
  readonly label: string;
  readonly hits: number;
}
export interface ScreenRecipeStep {
  readonly kind: string;
  readonly label?: string | null;
  readonly role?: string | null;
}
export interface ScreenRecipe {
  readonly goal: string;
  readonly steps: ReadonlyArray<ScreenRecipeStep>;
  readonly hits: number;
}
export interface ScreenMemoryEntry {
  readonly appKey: string;
  readonly controls: ReadonlyArray<ScreenControl>;
  readonly recipes: ReadonlyArray<ScreenRecipe>;
  readonly summary: string;
  readonly seenCount: number;
  readonly updatedAt: number;
}

// ---- Projects and workspace (section C) ----
export interface Project {
  readonly id: Id;
  readonly name: string;
  readonly path: string;
  readonly branch: string | null;
  /** Chats of the project, or null when the service cannot count them (the live service, for now). */
  readonly threadCount: number | null;
  readonly model: string | null;
  readonly lastOpenedAt: IsoTime | null;
  readonly archived?: boolean;
  /** Name of the agent that works on the project most. */
  readonly agent?: string | null;
  /** Folders Orbit reads for this project. */
  readonly sources?: ReadonlyArray<string>;
  readonly remoteUrl?: string | null;
  readonly missing?: boolean;
}
export type NewProject = Pick<Project, "name" | "path">;

// ---- Skills, hub, plugins (S-103..S-107) ----
export interface Skill {
  readonly automaticAgentIds?: ReadonlyArray<Id>;
  readonly appliedMerge?: { readonly id: string; readonly targetId: string; readonly targetName: string };
  readonly archived?: boolean | undefined;
  readonly mergedBody?: string | undefined;
  readonly sourceRef?: SuggestionSource | undefined;
  readonly id: Id;
  readonly name: string;
  readonly description: string;
  /** The skill file, in Markdown. */
  readonly body: string;
  readonly agentIds: ReadonlyArray<Id>;
  readonly source: "own" | "hub";
  /** The text before the last save of the body, or null. The editor says where the backup is. */
  readonly backup: string | null;
  /** True for a skill file outside Orbit (`~/.claude/skills` or a project): Orbit shows it and does not change it. */
  readonly readOnly?: boolean;
  /** Who made an own skill (ADR-181): the owner, or the CEO agent at once. Absent for a skill file outside Orbit. */
  readonly createdBy?: "owner" | "ceo" | undefined;
}
export type NewSkill = Pick<Skill, "name" | "description" | "body" | "sourceRef">;

export interface HubSkill {
  readonly id: Id;
  readonly name: string;
  readonly author: string;
  readonly description: string;
  readonly preview: string;
  readonly installed: boolean;
  readonly updateAvailable: boolean;
  /** Previewed and waiting for approve or reject. */
  readonly pending: boolean;
  readonly version: string;
  /** The owner changed the installed file by hand. */
  readonly handEdited: boolean;
  readonly flags: ReadonlyArray<HubFlag>;
}
export type HubFlagKind = "name-clash" | "shell" | "network" | "writes-files";
/** A review flag on a hub skill. Plain words, shown before the owner approves. */
export interface HubFlag {
  readonly kind: HubFlagKind;
  readonly text: string;
}

export type PluginKind = "mcp" | "skill-pack";
/** `untested`: on, but nothing has started or tested the server (the live service cannot yet). Never shown as ready. */
export type PluginStatus = "ready" | "off" | "failed" | "untested";
export interface Plugin {
  readonly previousSource?: string;
  readonly id: Id;
  readonly kind: PluginKind;
  readonly name: string;
  /** Command line of an MCP server, or the folder of a skill pack. */
  readonly source: string;
  readonly enabled: boolean;
  readonly trusted: boolean;
  readonly status: PluginStatus;
  /** The last test result or error text. */
  readonly detail: string | null;
  /** Tool names the last test found. Empty until a test ran. */
  readonly tools: ReadonlyArray<string>;
  readonly agentIds: ReadonlyArray<Id>;
}
export type NewPlugin = Pick<Plugin, "kind" | "name" | "source">;

// ---- Reply drafts (S-116) ----
export type ReplyDraftState = "drafting" | "ready" | "inserted" | "cancelled" | "failed";
export interface ReplyDraft {
  readonly id: Id;
  /** The app the message came from, for example "Mail". */
  readonly app: string;
  readonly message: string;
  readonly text: string;
  readonly state: ReplyDraftState;
  readonly createdAt: IsoTime;
  /** Who wrote the message, when known. */
  readonly sender?: string;
  /** Tone of the draft. Absent means "friendly". */
  readonly tone?: ReplyTone;
  /** Why a "failed" draft failed. */
  readonly error?: string | undefined;
}
export type NewReplyDraft = Pick<ReplyDraft, "app" | "message"> & { readonly tone?: ReplyTone };

// ---- Dashboard (S-070..S-079) ----
export interface TaskCounts {
  readonly queued: number;
  readonly running: number;
  readonly needsYou: number;
  readonly held: number;
  readonly done: number;
  readonly failed: number;
  /** Done in the last 24 hours. */
  readonly doneToday: number;
  /** Failed in the last 7 days. */
  readonly failedWeek: number;
}
/**
 * Counts that Orbit really knows (ADR-028). Each one is derived from the same data as its page.
 * Unknown stays `null`: `usage` is `null` until the model gateway exists.
 */
export interface DashboardStats {
  readonly agents: number;
  readonly tasks: TaskCounts;
  readonly repliesWaiting: number;
  /** Tasks that need you, failed tasks, and drafts that wait. The list of items can be shorter. */
  readonly needsYou: number;
  readonly automations: {
    readonly workflows: number;
    readonly workflowsOn: number;
    readonly routines: number;
    readonly routinesActive: number;
  };
  readonly memory: {
    readonly facts: number;
    readonly episodes: number;
    readonly notes: number;
    readonly suggestionsOpen: number;
  };
  readonly runner: RunnerStatus;
  readonly usage: UsageStats | null;
}
/** A short summary made from the counts with fixed templates. No model writes it. */
export interface Brief {
  readonly generatedAt: IsoTime;
  readonly lines: ReadonlyArray<string>;
}
/** A note about what goes wrong, with numbers and a suggested fix. */
export interface Notice {
  readonly id: Id;
  readonly text: string;
  readonly numbers: string;
  readonly suggestedFix: string;
  readonly dismissed: boolean;
}

export type * from "./overviewTypes";
