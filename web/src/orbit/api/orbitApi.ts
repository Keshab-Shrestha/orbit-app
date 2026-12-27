import type {
  Agent,
  Brief,
  DashboardStats,
  DashboardStatus,
  GitActivity,
  Id,
  NewAgent,
  NewProject,
  NewReplyDraft,
  NewRoutine,
  NewTask,
  NewWorkflow,
  Notice,
  NeedsYouItem,
  Project,
  RepliesStatus,
  ReplyClearScope,
  ReplyDraft,
  ReplyTone,
  RunResult,
  Routine,
  RunnerStatus,
  Task,
  UsageRange,
  UsageStatus,
  UsageSummary,
  Workflow,
  WorkflowRunRecord,
  Workspace,
} from "./types";
import type { LocalBackupConfigInput, LocalBackupState } from "./localBackupTypes";
import type { HelpersApi } from "./helpersTypes";
import type { ComputerApi } from "./computerTypes";
import type { AgentProposalsApi } from "./agentProposalTypes";
import type { ImprovementsApi } from "./improvementTypes";
import type { PreferencesApi } from "./preferencesTypes";
import type { BackgroundsApi } from "./backgroundsTypes";
import type { AppsApi } from "./appsTypes";
import type { BrainApi, HubApi, MemoryApi, PluginsApi, ServiceStatus, SkillsApi } from "./knowledgeTypes";

/** Every area of data. A page subscribes to the areas it shows. */
export type OrbitArea =
  | "agents"
  | "tasks"
  | "workflows"
  | "routines"
  | "memory"
  | "brain"
  | "projects"
  | "skills"
  | "hub"
  | "plugins"
  | "apps"
  | "replies"
  | "localBackup"
  | "dashboard"
  | "computer"
  | "improvements"
  | "preferences";

export interface OrbitChange {
  readonly area: OrbitArea;
  readonly type: "created" | "updated" | "deleted" | "reset";
  /** Absent for "reset" and for whole-area changes. */
  readonly id?: Id;
}

export type OrbitUnsubscribe = () => void;

/** The five calls every list has. `update` merges a partial value and rejects for an unknown id. */
export interface CrudApi<T extends { readonly id: Id }, TNew, TPatch = Partial<Omit<T, "id">>> {
  list(): Promise<ReadonlyArray<T>>;
  get(id: Id): Promise<T | null>;
  create(input: TNew): Promise<T>;
  update(id: Id, patch: TPatch): Promise<T>;
  remove(id: Id): Promise<void>;
}

export interface WorkflowRun {
  readonly workflowId: Id;
  readonly startedAt: string;
  readonly result: RunResult | "active";
  readonly durationMs: number | null;
}

/** Progress of a run, step by step. A step that follows a failed step is "skipped". */
export type RunProgress =
  | { readonly kind: "started" }
  | { readonly kind: "step"; readonly stepId: Id; readonly state: "running" | "ok" | "failed" | "skipped" }
  | { readonly kind: "finished"; readonly result: RunResult };

export interface WorkflowsApi extends CrudApi<Workflow, NewWorkflow> {
  cancelSteps?(id:string,run:string,revision:number,step:number):Promise<void>;
  controlExecution?(id:string, run:string, revision:number, paused:boolean):Promise<{paused:boolean}>;
  /** Queues a live workflow. The fixture can simulate progress before resolving. */
  run(id: Id, onProgress?: (progress: RunProgress) => void): Promise<WorkflowRun>;
  setEnabled(id: Id, enabled: boolean): Promise<Workflow>;
  /** A copy with " copy" in the name. It starts off and has no history. */
  duplicate(id: Id): Promise<Workflow>;
  /** The last runs, newest first. */
  history(id: Id): Promise<ReadonlyArray<WorkflowRunRecord>>;
  /** Reports whether this environment can queue workflows. */
  runner(): Promise<RunnerStatus>;
}

export interface RoutinesApi extends CrudApi<Routine, NewRoutine> {
  /** Pauses or resumes. A paused routine stays saved. */
  pause(id: Id, paused: boolean): Promise<Routine>;
}

/**
 * The one client the Orbit pages use. `mockApi.ts` answers from memory. A live client
 * (RPCs to the Rust server) comes later and must keep this shape.
 */
export interface OrbitApi {
  readonly agents: CrudApi<Agent, NewAgent>;
  /** Extra calls of the Agents and Board pages. */
  readonly helpers: HelpersApi;
  readonly tasks: CrudApi<Task, NewTask, Partial<Omit<Task, "id">> & {readonly claimQueuedAt?: string}>;
  readonly workflows: WorkflowsApi;
  readonly routines: RoutinesApi;
  readonly memory: MemoryApi;
  readonly brain: BrainApi;
  readonly projects: CrudApi<Project, NewProject>;
  readonly skills: SkillsApi;
  readonly hub: HubApi;
  readonly plugins: PluginsApi;
  /** Small apps that an agent writes (ADR-076). The owner approves each change on the Apps page. */
  readonly apps: AppsApi;
  /** New agents that an agent proposes (ADR-146). The owner approves each one on the Agents page. */
  readonly agentProposals: AgentProposalsApi;
  /** Edits that an Improver agent makes to souls and own skills. Small ones apply at once; the owner approves the rest and can revert any. */
  readonly improvements: ImprovementsApi;
  /** The window's preferences as the file `~/.orbit/preferences.json`. The file wins over local storage. */
  readonly preferences: PreferencesApi;
  /** The picture files in `~/.orbit/backgrounds/`. The window shows one behind the app (a client setting names it). */
  readonly backgrounds: BackgroundsApi;
  /**
   * Reply drafts (ADR-028). The live service keeps drafts that a later channel writer makes. Nothing makes one yet, so the
   * live list is empty and `status()` says so. Insert never sends a message: sending needs the owner's approval per message.
   */
  readonly replies: {
    status(): Promise<RepliesStatus>;
    list(): Promise<ReadonlyArray<ReplyDraft>>;
    /** Starts a draft from a pasted message. Needs `status().drafting`: the live service rejects with `not_available`. */
    draft(input: NewReplyDraft): Promise<ReplyDraft>;
    /** Replaces the draft text with the user's edit. Rejects when the draft is already inserted or dismissed. */
    edit(id: Id, text: string): Promise<ReplyDraft>;
    /** Drafts again in a tone. Needs `status().drafting`. */
    regenerate(id: Id, tone: ReplyTone): Promise<ReplyDraft>;
    /** Marks the draft inserted and returns it with its text, for the page to put on the clipboard. Sends nothing. */
    insert(id: Id): Promise<ReplyDraft>;
    dismiss(id: Id): Promise<ReplyDraft>;
    /** Deletes drafts for good: the file bytes are overwritten. `decided` keeps the drafts that wait for you. */
    clear(scope: ReplyClearScope): Promise<void>;
  };
  readonly localBackup: {
    /** `available: false`: the live service has no local model server yet (M2). Every other call rejects with `not_available`. */
    status(): Promise<ServiceStatus>;
    get(): Promise<LocalBackupState>;
    /** Saves the server settings. A save clears the conversation and the check. Rejects for a non-loopback URL. */
    save(input: LocalBackupConfigInput): Promise<LocalBackupState>;
    /** Asks the server if it answers. The result is in `check`. */
    check(): Promise<LocalBackupState>;
    /** One non-streaming completion. Rejects when the server does not answer. */
    send(text: string): Promise<LocalBackupState>;
    clear(): Promise<LocalBackupState>;
  };
  /**
   * The Home page (ADR-028). Counts, "needs you", the brief and the notices come from real data. What Orbit cannot know
   * is `null` or has a `false` in `status()`: token use and cost (no model gateway) and git activity (no workspace).
   */
  readonly dashboard: {
    status(): Promise<DashboardStatus>;
    stats(): Promise<DashboardStats>;
    /** The state of the usage observer (ADR-030). */
    usageStatus(): Promise<UsageStatus>;
    /** Token totals, groups and one bucket for each day. Days follow the UTC offset of the window. */
    usageSummary(range: UsageRange): Promise<UsageSummary>;
    /** What waits for you, newest first. A short list: `stats().needsYou` is the true total. */
    needsYou(): Promise<ReadonlyArray<NeedsYouItem>>;
    brief(): Promise<Brief>;
    /** Notices that you have not dismissed. Each one is a real condition of the data. */
    notices(): Promise<ReadonlyArray<Notice>>;
    /** Rejects for an id that is not a current notice. */
    dismissNotice(id: Id): Promise<void>;
    /** Needs `status().git`: the live service rejects with `not_available`. */
    git(): Promise<GitActivity>;
  };
  /** Computer control (ADR-036, ADR-037, ADR-038): the owner's switch, caps and audit. Stage 2 is a dry run: nothing reaches the Mac. */
  readonly computer: ComputerApi;
  readonly workspace: {
    /** `available: false`: the workspace is not connected. `readOnly: true`: files, changes and git can be read, and `commit` rejects with `not_available` (ADR-089). */
    status(): Promise<ServiceStatus>;
    get(projectId: Id): Promise<Workspace>;
    /** Commits all changes. Rejects for an empty message or no changes. */
    commit(projectId: Id, message: string): Promise<Workspace>;
  };
  /** Calls `listener` after every change in `area`. Returns a function that stops it. */
  subscribe(area: OrbitArea, listener: (change: OrbitChange) => void): OrbitUnsubscribe;
}
