import type { SuggestionSource } from "@orbit/contracts";
// Types for the Memory, Brain, Skills hub and Plugins pages that are not part of the base set.
import type { CrudApi } from "./orbitApi";
import type {
  BrainGraph,
  BrainNode,
  BrainSource,
  HubSkill,
  Id,
  IsoTime,
  MemoryFact,
  NewPlugin,
  NewSkill,
  Plugin,
  RagEmbeddingInput,
  RagQueryInput,
  RagResponse,
  ScreenMemoryEntry,
  Skill,
  UnembeddedRagNode,
} from "./types";

/** A fact Orbit would like to keep. The owner accepts or denies it. */
export interface MemorySuggestion {
  readonly id: Id;
  readonly text: string;
  readonly source: string;
  readonly sourceRef?: SuggestionSource | undefined;
  readonly createdAt: IsoTime;
}

export interface MemoryStatus {
  readonly lastIndexedAt: IsoTime | null;
  readonly indexing: boolean;
  /** Chats the owner chose to keep in memory. */
  readonly keptChats: number;
}

export type NewMemoryFact = Pick<MemoryFact, "text"> & {
  readonly kind?: "fact" | "note";
  readonly source?: string;
};

/**
 * Whether a write side exists. The mock says yes. The live service says no until it does (ADR-027):
 * for the hub, can a skill be installed; for skills, can Orbit write a skill file; for plugins, can Orbit start and test a server.
 */
export interface ServiceStatus {
  readonly available: boolean;
  /** The workspace only: files, changes and git can be read, and nothing can be written (ADR-089). The page hides the terminal, the browser and Commit. */
  readonly readOnly?: boolean;
}

/** The hub status: `available` as for every service, and the GitHub repo that the owner named (ADR-090). `null` or missing: no source yet. */
export interface HubStatus extends ServiceStatus {
  readonly source?: string | null;
}

/** How many skills the hub may install at one time. */
export interface HubLimits {
  readonly installed: number;
  readonly max: number;
}

// ---- The sub-APIs of OrbitApi ----

export interface MemoryApi {
  list(): Promise<ReadonlyArray<MemoryFact>>;
  add(input: NewMemoryFact): Promise<MemoryFact>;
  /** Changes the text of a fact, an episode or a note. */
  edit(id: Id, text: string): Promise<MemoryFact>;
  forget(id: Id): Promise<void>;
  clear(kind?: MemoryFact["kind"]): Promise<void>;
  /** Keeps a chat in memory as an episode. */
  keepChat(chatTitle: string): Promise<MemoryFact>;
  status(): Promise<MemoryStatus>;
  suggestions: {
    /** Open suggestions only. */
    list(): Promise<ReadonlyArray<MemorySuggestion>>;
    propose(input: { readonly text: string; readonly sourceRef: SuggestionSource }): Promise<MemorySuggestion>;
    /** Keeps the fact. Returns it. */
    accept(id: Id): Promise<MemoryFact>;
    deny(id: Id): Promise<void>;
    /** Takes back the last accept or deny of this suggestion. */
    undo(id: Id): Promise<void>;
  };
}

export interface BrainApi {
  importChunks?(chunks: readonly {title: string; body: string; origin: string}[]): Promise<{saved:number}>;
  graph(): Promise<BrainGraph>;
  saveNote(note: Pick<BrainNode, "title" | "body"> & { readonly id?: Id; readonly mergeFrom?: BrainNode;readonly base?:[string,string]; readonly event?: string; readonly origin?: string }): Promise<BrainNode>;
  deleteNote(id: Id): Promise<void>;
  search(query: string): Promise<ReadonlyArray<BrainNode>>;
  rag(input: RagQueryInput): Promise<RagResponse>;
  ragEmbed(items: ReadonlyArray<RagEmbeddingInput>): Promise<{ readonly saved: number }>;
  ragUnembedded(limit?: number): Promise<ReadonlyArray<UnembeddedRagNode>>;
  screenMemory(): Promise<ReadonlyArray<ScreenMemoryEntry>>;
  forgetScreenMemory(appKey: string): Promise<void>;
  addSource(path: string): Promise<BrainSource>;
  removeSource(id: Id): Promise<void>;
  /** Starts a sync and returns at once: poll or listen for the end. Rejects (409 `source_disabled`) when the source is off. */
  syncSource(id: Id): Promise<BrainSource>;
  /** Sets the consent to read a folder, or the documents switch. A missing field stays. */
  updateSource(id: Id, patch: { readonly enabled?: boolean; readonly includeDocuments?: boolean }): Promise<BrainSource>;
}

export interface HubApi {
  /** `available: false` means Orbit cannot keep hub skills (no data folder). `source` is the repo that the owner named. */
  status(): Promise<HubStatus>;
  /** The one GitHub repo `owner/repo` that the hub reads skills from (ADR-090). `set` rejects with `invalid_input` for a bad name. */
  source: {
    get(): Promise<string | null>;
    set(repo: string): Promise<string | null>;
  };
  search(query: string): Promise<ReadonlyArray<HubSkill>>;
  limits(): Promise<HubLimits>;
  /** Approve: installs a skill. Rejects when the limit is reached. */
  install(id: Id): Promise<HubSkill>;
  revision?(id: Id,restore:boolean,expected?:[string,string,string]):Promise<[string,string,string]>;
  /** Reject: drops a pending skill. */
  reject(id: Id): Promise<HubSkill>;
  /** Rejects for a hand-edited skill unless `force` is true. */
  uninstall(id: Id, options?: { readonly force?: boolean }): Promise<HubSkill>;
  update(id: Id): Promise<HubSkill>;
}

export interface ProbeStatus extends ServiceStatus {
  readonly probe?: {
    readonly id: string;
    readonly token: string;
    readonly stage: "starting" | "initializing" | "discovering" | "saving" | "stopping";
  };
}
export type PluginsApi = CrudApi<Plugin, NewPlugin> & {
  /** Starts the server and lists its tools. Rejects with the code `not_available` when `status().available` is false. */
  pinVersion?(id: Id, expectedSource: string, version: string): Promise<Plugin>;
  test(id: Id): Promise<Plugin>;
  stopTest?(id: Id, token: string): Promise<void>;
  status(): Promise<ProbeStatus>;
};

export interface SkillVersion {
  readonly id: string;
  readonly supersededAt: number | null;
}

export type SkillText = Pick<Skill, "name" | "description" | "body">;

export interface SkillVersionComparison {
  readonly current: SkillText;
  readonly previous: SkillText;
  readonly currentToken: string;
}

export type SkillsApi = CrudApi<Skill, NewSkill> & {
  status(): Promise<ServiceStatus>;
  versions(id: Id): Promise<readonly SkillVersion[]>;
  compareVersion(id: Id, version: string): Promise<SkillVersionComparison>;
  restoreVersion(id: Id, version: string, currentToken: string): Promise<void>;
};
