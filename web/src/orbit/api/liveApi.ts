import { macDesktop } from "../../lib/macDefaults";
import { duplicateNote, preserveNeighbors } from "../knowledge/noteMerge";
// The live OrbitApi: every area, over `/orbit/api`. An area with no real source yet answers a status call that says so
// (hub, skills write side, plugins test, workflows runner, usage, git, replies, local backup, workspace): see ADR-026, ADR-027, ADR-028.
// Inside Orbit.app no area falls back to the mock (see composeApi.ts). The mock is for a plain browser tab.

import type { HelpersApi, SoulVersion, TaskDetail, AgentUsage } from "./helpersTypes";
import { createLiveHttp, OrbitApiError, type LiveHttp, type LiveOptions } from "./liveHttp";
import { liveRoutines, liveWorkflows } from "./liveAutomations";
import { liveDashboard, liveLocalBackup, liveReplies, liveWorkspace } from "./liveHome";
import { liveApps } from "./liveApps";
import { liveComputer } from "./liveComputer";
import { liveHub, livePlugins, liveProjects, liveSkills } from "./liveLibrary";
import type { CrudApi, OrbitApi, OrbitArea, OrbitChange, OrbitUnsubscribe, RoutinesApi, WorkflowsApi } from "./orbitApi";
import type { AgentProposalsApi } from "./agentProposalTypes";
import type { ImprovementsApi } from "./improvementTypes";
import { liveImprovements } from "./liveImprovements";
import type { PreferencesApi } from "./preferencesTypes";
import { livePreferences } from "./livePreferences";
import { liveBackgrounds } from "./liveBackgrounds";
import type { BackgroundsApi } from "./backgroundsTypes";
import type { AppsApi } from "./appsTypes";
import { liveAgentProposals } from "./liveAgentProposals";
import type { BrainApi, HubApi, MemoryApi, MemoryStatus, MemorySuggestion, PluginsApi, SkillsApi } from "./knowledgeTypes";
import type { Agent, BrainGraph, BrainNode, BrainSource, Id, MemoryFact, NewAgent, NewPlugin, NewProject, NewSkill, NewTask, Plugin, Project, RagEmbeddingInput, RagQueryInput, RagResponse, Routine, ScreenMemoryEntry, Skill, Task, TaskState, UnembeddedRagNode, Workflow } from "./types";

/** The areas the live slice owns. All of them: the `satisfies` below fails to compile when an area is added and not listed. */
const AREA_FLAGS = {
  agents: true,
  tasks: true,
  workflows: true,
  routines: true,
  memory: true,
  brain: true,
  projects: true,
  skills: true,
  hub: true,
  plugins: true,
  apps: true,
  replies: true,
  localBackup: true,
  dashboard: true,
  computer: true,
  improvements: true,
  preferences: true,
} as const satisfies Record<OrbitArea, true>;
export const LIVE_AREAS = Object.keys(AREA_FLAGS) as ReadonlyArray<OrbitArea>;

export interface LiveSlice {
  readonly agents: CrudApi<Agent, NewAgent>;
  readonly tasks: CrudApi<Task, NewTask>;
  readonly helpers: HelpersApi;
  readonly memory: MemoryApi;
  readonly brain: BrainApi;
  readonly workflows: WorkflowsApi;
  readonly routines: RoutinesApi;
  readonly projects: CrudApi<Project, NewProject>;
  readonly skills: SkillsApi;
  readonly hub: HubApi;
  readonly plugins: PluginsApi;
  readonly apps: AppsApi;
  readonly agentProposals: AgentProposalsApi;
  readonly improvements: ImprovementsApi;
  readonly preferences: PreferencesApi;
  readonly backgrounds: BackgroundsApi;
  readonly replies: OrbitApi["replies"];
  readonly localBackup: OrbitApi["localBackup"];
  readonly dashboard: OrbitApi["dashboard"];
  readonly computer: OrbitApi["computer"];
  readonly workspace: OrbitApi["workspace"];
  subscribe(area: OrbitArea, listener: (change: OrbitChange) => void): OrbitUnsubscribe;
  /** Resolves when the service answers with the version this page speaks. */
  health: LiveHttp["health"];
}

const seg = (id: Id) => encodeURIComponent(id);

function crud<T extends { readonly id: Id }, TNew>(
  http: LiveHttp,
  collection: "agents" | "tasks" | "workflows" | "routines" | "projects" | "skills" | "plugins",
): CrudApi<T, TNew> {
  return {
    list: async () => (await http.request<{ items: T[] }>("GET", `/${collection}`)).items,
    async get(id) {
      try {
        return await http.request<T>("GET", `/${collection}/${seg(id)}`);
      } catch (cause) {
        if (cause instanceof OrbitApiError && cause.code === "not_found") return null;
        throw cause;
      }
    },
    create: (input) => http.request<T>("POST", `/${collection}`, input),
    async update(id, patch) {
      const field = collection === "agents" ? "maxRuns" : collection === "tasks" ? "rating" : null;
      if (field && patch && typeof patch === "object" && field in patch) {
        const value = Reflect.get(patch, field);
        if (typeof value === "number" && !Number.isInteger(value)) {
          throw new OrbitApiError(400, "invalid_input", `${field} must be a whole number.`);
        }
      }
      return http.request<T>("PATCH", `/${collection}/${seg(id)}`, patch);
    },
    remove: async (id) => {
      await http.request<undefined>("DELETE", `/${collection}/${seg(id)}`);
    },
  };
}

interface WireSoulVersion {
  readonly version: number;
  readonly text: string;
  /** Epoch milliseconds. */
  readonly savedAt: number;
}

const soulVersionFromWire = (wire: WireSoulVersion): SoulVersion => ({
  version: wire.version,
  text: wire.text,
  savedAt: Number.isFinite(wire.savedAt) ? new Date(wire.savedAt).toISOString() : "",
});

function helpers(http: LiveHttp): HelpersApi {
  const runMoves = new Map<string, Promise<void>>();
  return {
    // The server sends `savedAt` as epoch milliseconds. The web type holds an ISO text.
    soulVersions: async (agentId) =>
      (await http.request<{ items: WireSoulVersion[] }>("GET", `/agents/${seg(agentId)}/souls`)).items.map(soulVersionFromWire),
    saveSoul: async (agentId, input) =>
      soulVersionFromWire(await http.request<WireSoulVersion>("POST", `/agents/${seg(agentId)}/souls`, { text: input.text })),
    setPaused: async (agentId, paused) => {
      await http.request<Agent>("PATCH", `/agents/${seg(agentId)}`, {
        status: paused ? "paused" : "idle",
      });
    },
    setReportsTo: async (agentId, managerId) => {
      await http.request<Agent>("PATCH", `/agents/${seg(agentId)}`, { reportsTo: managerId });
    },
    usage: (agentId) => http.request<AgentUsage>("GET", `/agents/${seg(agentId)}/usage`),
    taskDetail: (taskId) => http.request<TaskDetail>("GET", `/tasks/${seg(taskId)}/detail`),
    moveTask: async (taskId, to: TaskState) => {
      await http.request<Task>("PATCH", `/tasks/${seg(taskId)}`, { state: to });
    },
    moveTaskFromRun: async (taskId, lane, runStartedAtMs) => {
      // The run and workflow hosts can both move a task while a request is in flight.
      const previous = runMoves.get(taskId);
      const request = (previous ?? Promise.resolve()).catch(() => undefined).then(async () => {
        await http.request<Task>("POST", `/tasks/${seg(taskId)}/run-lane`, { lane, ...(runStartedAtMs === undefined ? {} : { runStartedAtMs }) });
      });
      runMoves.set(taskId, request);
      try {
        await request;
      } finally {
        if (runMoves.get(taskId) === request) runMoves.delete(taskId);
      }
    },
    addNote: async (taskId, text) => {
      await http.request<undefined>("POST", `/tasks/${seg(taskId)}/notes`, { text });
    },
    // The service keeps no checkpoint. The window undoes a run through the checkpoints of its chat thread (ADR-087).
    undoCheckpoint: async (taskId, checkpointId) => {
      throw new OrbitApiError(404, "not_found", `Task "${taskId}" has no checkpoint "${checkpointId}".`);
    },
  };
}

function memory(http: LiveHttp): MemoryApi {
  const items = async <T>(path: string) => (await http.request<{ items: T[] }>("GET", path)).items;
  const decide = async (id: Id, action: "deny" | "undo") => {
    await http.request<undefined>("POST", `/memory/suggestions/${seg(id)}/${action}`);
  };
  return {
    list: () => items<MemoryFact>("/memory/items"),
    add: (input) => http.request<MemoryFact>("POST", "/memory/items", input),
    edit: (id, text) => http.request<MemoryFact>("PATCH", `/memory/items/${seg(id)}`, { text }),
    forget: async (id) => {
      await http.request<undefined>("DELETE", `/memory/items/${seg(id)}`);
    },
    clear: async (kind) => {
      await http.request<undefined>("POST", "/memory/clear", { kind: kind ?? null });
    },
    keepChat: (chatTitle) => http.request<MemoryFact>("POST", "/memory/chats", { title: chatTitle }),
    status: () => http.request<MemoryStatus>("GET", "/memory/status"),
    suggestions: {
      list: () => items<MemorySuggestion>("/memory/suggestions"),
      propose: (input) => http.request<MemorySuggestion>("POST", "/memory/suggestions", input),
      accept: (id) => http.request<MemoryFact>("POST", `/memory/suggestions/${seg(id)}/accept`),
      deny: (id) => decide(id, "deny"),
      undo: (id) => decide(id, "undo"),
    },
  };
}

function brain(http: LiveHttp): BrainApi {
  const graph = async () => {
    const data=await http.request<BrainGraph>("GET","/brain/graph");
    if(!macDesktop) return data;
    const {links,private:excluded}=await http.request<{links:[string,string][];private:string[]}>("GET","/brain/journal");
    const ids=new Set(data.nodes.map(n=>n.id));
    return {...data,excluded,preserved:links.filter(([a,b])=>ids.has(a)&&ids.has(b))};
  };
  const saveNote: BrainApi["saveNote"] = ({ id, title, body, base, mergeFrom, event, origin }) => {
    const write = async () => {
      if(macDesktop){
        // Folder imports already checked exact bodies. Source chunks never merge by
        // similarity, and the journal still checks for duplicates inside its transaction.
        const folderChunk = origin && body.startsWith("Source · ");
        const candidate=mergeFrom ?? (!id && !folderChunk ? duplicateNote((await graph()).nodes,title,body)?.node : undefined);
        const neighbors=candidate ? preserveNeighbors(candidate.id) : [];
        return http.request<BrainNode>("POST","/brain/journal",{id,title,body,base,expected:mergeFrom?.body,event,origin,neighbors});
      }
      return id === undefined
        ? http.request<BrainNode>("POST", "/brain/notes", { title, body })
        : http.request<BrainNode>("PATCH", `/brain/notes/${seg(id)}`, { title, body });
    };
    return macDesktop && navigator.locks ? navigator.locks.request("orbit.memory.write",write) : write();
  };
  return {
    graph,
    saveNote,
    importChunks: chunks => http.request<{saved:number}>("POST", "/brain/import", chunks),
    deleteNote: async (id) => {
      await http.request<undefined>("DELETE", `/brain/notes/${seg(id)}`);
    },
    // The search text goes in the body, not in the URL.
    search: async (query) => (await http.request<{ items: BrainNode[] }>("POST", "/brain/search", { query })).items,
    rag: (input: RagQueryInput) => http.request<RagResponse>("POST", "/brain/rag", input),
    ragEmbed: (items: ReadonlyArray<RagEmbeddingInput>) => http.request<{ readonly saved: number }>("POST", "/brain/rag/embed", { items }),
    ragUnembedded: async (limit = 20) => (await http.request<{ items: UnembeddedRagNode[] }>("POST", "/brain/rag/unembedded", { limit })).items,
    screenMemory: async () => (await http.request<{ items: ScreenMemoryEntry[] }>("GET", "/brain/screen-memory")).items,
    forgetScreenMemory: async (appKey) => {
      await http.request<undefined>("DELETE", `/brain/screen-memory/${seg(appKey)}`);
    },
    addSource: (path) => http.request<BrainSource>("POST", "/brain/sources", { path }),
    removeSource: async (id) => {
      await http.request<undefined>("DELETE", `/brain/sources/${seg(id)}`);
    },
    syncSource: (id) => http.request<BrainSource>("POST", `/brain/sources/${seg(id)}/sync`),
    updateSource: (id, patch) => http.request<BrainSource>("PATCH", `/brain/sources/${seg(id)}`, patch),
  };
}

export function createLiveSlice(options: LiveOptions = {}): LiveSlice {
  const http = createLiveHttp(options);
  return {
    agents: crud<Agent, NewAgent>(http, "agents"),
    tasks: crud<Task, NewTask>(http, "tasks"),
    helpers: helpers(http),
    memory: memory(http),
    brain: brain(http),
    workflows: liveWorkflows(http, crud<Workflow, Parameters<WorkflowsApi["create"]>[0]>(http, "workflows")),
    routines: liveRoutines(http, crud<Routine, Parameters<RoutinesApi["create"]>[0]>(http, "routines")),
    projects: liveProjects(crud<Project, NewProject>(http, "projects")),
    skills: liveSkills(http, crud<Skill, NewSkill>(http, "skills")),
    hub: liveHub(http),
    plugins: livePlugins(http, crud<Plugin, NewPlugin>(http, "plugins")),
    apps: liveApps(http),
    agentProposals: liveAgentProposals(http),
    improvements: liveImprovements(http),
    preferences: livePreferences(http),
    backgrounds: liveBackgrounds(http),
    replies: liveReplies(http),
    localBackup: liveLocalBackup(http),
    dashboard: liveDashboard(http),
    computer: liveComputer(http),
    workspace: liveWorkspace(http),
    subscribe: http.subscribe,
    health: http.health,
  };
}
