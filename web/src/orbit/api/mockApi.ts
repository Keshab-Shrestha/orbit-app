import { managerChoices } from "../helpers/orgModel";
import { DEFAULT_MAX_RUNS, MAX_RUNS, MIN_RUNS, SOUL_MAX } from "../helpers/agentForm";
import { OrbitApiError } from "./liveHttp";
import type { OrbitApi } from "./orbitApi";
import {
  agentFixtures,
  brainFixture,
  hubSkillFixtures,
  memoryFixtures,
  memoryStatusFixture,
  pluginFixtures,
  routineFixtures,
  skillFixtures,
  suggestionFixtures,
  taskFixtures,
  workflowFixtures,
  workflowRunFixtures,
} from "./fixtures";
import { createDashboardMock } from "./mockDashboard";
import { createMockBus } from "./mockBus";
import { createMockCollection, crudFor } from "./mockCollection";
import { createBrainMock } from "./mockBrain";
import { createHubMock, createMemoryMock, createPluginsMock, createSkillsMock } from "./mockKnowledge";
import { createHelpersMock } from "./mockHelpers";
import { createLocalBackupMock } from "./mockLocalBackup";
import { createAppsMock } from "./mockApps";
import { createImprovementsMock } from "./mockImprovements";
import { createPreferencesMock } from "./mockPreferences";
import { createBackgroundsMock } from "./mockBackgrounds";
import { createComputerMock } from "./mockComputer";
import { createMockWorkflows } from "./mockWorkflows";
import { createOverviewMock, seedProjects, seedReplies } from "./mockOverview";
import type { Agent, NewAgent, NewTask, ReplyDraft, Task } from "./types";

export interface MockOrbitApiOptions {
  /** Clock. Tests pass a fixed one. */
  readonly now?: () => Date;
  /** Seeds fictional memory and graph records for an explicit mock/demo session. */
  readonly seedMemoryFixtures?: boolean;
  /** How long a reply draft stays in "drafting". Default 400 ms. */
  readonly draftDelayMs?: number;
  /** How long the mock local server takes to check or answer. Default 400 ms. */
  readonly localBackupDelayMs?: number;
  /** How many hub skills may be installed. Default 30. */
  readonly hubInstallLimit?: number;
  /** Time of one step of a workflow run. Default 700 ms. */
  readonly runStepMs?: number;
}

const DEFAULT_DRAFT_DELAY_MS = 400;

/** What a test may do to a mock that `OrbitApi` itself cannot: a reply draft has no create call (a channel writer makes drafts). */
export interface MockSeeds {
  /** Like a channel writer of a later milestone: puts a draft that waits for the owner (state `ready`) into the mock. */
  readonly seedReply: (reply: { readonly channel: string; readonly from?: string; readonly message: string; readonly text: string }) => ReplyDraft;
}

/** An OrbitApi that answers from memory. It makes no network call and keeps no file. */
export function createMockOrbitApi(options: MockOrbitApiOptions = {}): OrbitApi {
  return createMockOrbitApiWithSeeds(options).api;
}

/** Like `createMockOrbitApi`, with the seeds for the contract test of reply drafts. */
export function createMockOrbitApiWithSeeds(options: MockOrbitApiOptions = {}): { readonly api: OrbitApi } & MockSeeds {
  const now = options.now ?? (() => new Date());
  const seedMemoryFixtures = options.seedMemoryFixtures ?? true;
  const iso = () => now().toISOString();
  const bus = createMockBus();

  const agents = createMockCollection("agents", agentFixtures, bus);
  const tasks = createMockCollection("tasks", taskFixtures, bus);
  const workflows = createMockCollection("workflows", workflowFixtures, bus);
  const routines = createMockCollection("routines", routineFixtures, bus);
  const memory = createMockCollection("memory", seedMemoryFixtures ? memoryFixtures : [], bus);
  const projects = createMockCollection("projects", seedProjects(), bus);
  const skills = createMockCollection("skills", skillFixtures, bus);
  const hub = createMockCollection("hub", hubSkillFixtures, bus);
  const replies = createMockCollection("replies", seedReplies(), bus);
  const overview = createOverviewMock({
    bus,
    now,
    replies,
    projects,
    draftDelayMs: options.draftDelayMs ?? DEFAULT_DRAFT_DELAY_MS,
  });
  const agentCrud = crudFor<Agent, NewAgent>(agents, (input, id): Agent => ({
    id,
    name: input.name,
    role: input.role,
    status: "idle",
    model: null,
    reportsTo: input.reportsTo ?? null,
    tier: input.tier ?? "agent",
    department: input.department ?? null,
    maxRuns: input.maxRuns ?? DEFAULT_MAX_RUNS,
    soulVersion: 1,
    soul: input.soul ?? "",
    browser: false,
    folderGrants: [],
    skillIds: [],
    createdBy: "owner",
  }));
  /** Like the live service: the run limit is a whole number from 1 to 10. */
  const refuseBadMaxRuns = (maxRuns: number | undefined) => {
    if (maxRuns !== undefined && (!Number.isInteger(maxRuns) || maxRuns < MIN_RUNS || maxRuns > MAX_RUNS)) {
      throw new OrbitApiError(400, "invalid_input", `Runs at once must be a whole number from ${MIN_RUNS} to ${MAX_RUNS}`);
    }
  };
  /** Like the live service: a rating is a whole number from 1 to 5, a note has at most 500 characters. */
  const refuseBadRating = (patch: { rating?: number | null; ratingNote?: string | null }) => {
    const { rating, ratingNote } = patch;
    if (rating != null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
      throw new OrbitApiError(400, "invalid_input", "A rating is a whole number from 1 to 5");
    }
    if (ratingNote != null && ratingNote.trim().length > 500) {
      throw new OrbitApiError(400, "invalid_input", "The note can have at most 500 characters");
    }
  };
  const taskCrud = crudFor<Task, NewTask>(tasks, (input, id) => ({
    id,
    title: input.title,
    detail: input.detail ?? "",
    agentId: input.agentId ?? null,
    state: "queued",
    labels: input.labels ?? [],
    planId: null,
    parentId: null,
    rating: null,
    ratingNote: null,
    createdAt: iso(),
    updatedAt: iso(),
  }));
  /** Like the live service: one CEO at most. */
  const refuseSecondCeo = (tier: Agent["tier"] | undefined, selfId: string | null) => {
    if (tier === "ceo" && agents.rows().some((row) => row.tier === "ceo" && row.id !== selfId)) {
      throw new OrbitApiError(409, "ceo_exists", "Only one agent can be the CEO");
    }
  };
  /** Like the live service: a step or routine that named the agent stays and loses the link. */
  const unlinkAgent = (agentId: string) => {
    for (const workflow of workflows.rows().filter((row) => row.steps.some((step) => step.agentId === agentId))) {
      workflows.replace(workflow.id, (row) => ({ ...row, steps: row.steps.map((step) => (step.agentId === agentId ? { ...step, agentId: "" } : step)) }));
    }
    for (const routine of routines.rows().filter((row) => row.agentId === agentId)) {
      routines.replace(routine.id, (row) => ({ ...row, agentId: null }));
    }
  };

  /** Like the live service: a draft that is inserted or dismissed cannot change again. A model draft that is still drafting or failed can only be dismissed. */
  const setReply = (id: string, from: ReadonlyArray<ReplyDraft["state"]>, state: ReplyDraft["state"]): ReplyDraft =>
    replies.replace(id, (reply) => {
      if (!from.includes(reply.state)) throw new Error(`Orbit mock: the draft "${id}" is ${reply.state}, so it cannot become ${state}.`);
      return { ...reply, state };
    });
  const memoryApi = createMemoryMock(
    memory,
    seedMemoryFixtures ? suggestionFixtures : [],
    seedMemoryFixtures ? memoryStatusFixture : { lastIndexedAt: null, indexing: false, keptChats: 0 },
    bus,
    iso,
  );

  const api: OrbitApi = {
    helpers: createHelpersMock({ agents, tasks, bus, iso }),
    agents: {
      ...agentCrud,
      async create(input) {
        refuseSecondCeo(input.tier, null);
        refuseBadMaxRuns(input.maxRuns);
        if ((input.soul ?? "").length > SOUL_MAX) throw new OrbitApiError(400, "invalid_input", "The soul is too long");
        if (input.reportsTo && !agents.rows().some((row) => row.id === input.reportsTo)) {
          throw new OrbitApiError(400, "invalid_input", "The manager does not exist");
        }
        return agentCrud.create(input);
      },
      async update(id, patch) {
        refuseSecondCeo(patch.tier, id);
        refuseBadMaxRuns(patch.maxRuns);
        if (patch.reportsTo && !managerChoices(agents.rows(), id).some((row) => row.id === patch.reportsTo)) {
          throw new Error("Orbit mock: an agent cannot report to itself or to its own reports.");
        }
        return agentCrud.update(id, patch);
      },
      async remove(id) {
        await agentCrud.remove(id);
        unlinkAgent(id);
      },
    },
    tasks: {
      ...taskCrud,
      async update(id, patch) {
        refuseBadRating(patch);
        const note = patch.ratingNote;
        return taskCrud.update(id, note === undefined ? patch : { ...patch, ratingNote: note === null ? null : note.trim() || null });
      },
    },
    workflows: createMockWorkflows({
      workflows,
      agents,
      history: workflowRunFixtures,
      iso,
      stepMs: options.runStepMs ?? 700,
    }),
    routines: {
      ...crudFor(routines, (input, id) => ({
        id,
        name: input.name,
        schedule: input.schedule,
        agentId: input.agentId ?? null,
        prompt: input.prompt,
        paused: false,
        lastRunAt: null,
        lastResult: null,
        nextRunAt: null,
      })),
      pause: async (id, paused) =>
        routines.replace(id, (routine) => ({ ...routine, paused })),
    },
    memory: memoryApi,
    brain: createBrainMock(seedMemoryFixtures ? brainFixture : { nodes: [], edges: [], sources: [] }, bus, iso),
    projects: crudFor(projects, (input, id) => ({
      id,
      name: input.name,
      path: input.path,
      branch: null,
      threadCount: 0,
      model: null,
      lastOpenedAt: null,
    })),
    skills: createSkillsMock(skills),
    hub: createHubMock(hub, options.hubInstallLimit),
    plugins: createPluginsMock(pluginFixtures, bus),
    replies: {
      status: async () => ({ channels: true, drafting: true }),
      list: async () => replies.rows(),
      ...overview.replies,
      async edit(id, text) {
        if (text.trim() === "") throw new Error("Orbit mock: the draft text must not be empty.");
        return replies.replace(id, (reply) => {
          if (reply.state !== "ready") throw new Error(`Orbit mock: the draft "${id}" is ${reply.state}, so its text cannot change.`);
          return { ...reply, text };
        });
      },
      insert: async (id) => setReply(id, ["ready"], "inserted"),
      dismiss: async (id) => setReply(id, ["drafting", "ready", "failed"], "cancelled"),
      async clear(scope) {
        // Like the live service: `decided` keeps the drafts that wait. A draft that is still drafting or failed waits too.
        const decided = (reply: ReplyDraft) => reply.state === "inserted" || reply.state === "cancelled";
        for (const reply of replies.rows().filter((row) => scope === "all" || decided(row))) replies.drop(reply.id);
      },
    },
    localBackup: createLocalBackupMock(bus, options.localBackupDelayMs ?? 400),
    dashboard: createDashboardMock({ bus, now, agents, tasks, replies, workflows, routines, memory: memoryApi }),
    computer: createComputerMock(bus),
    apps: createAppsMock(bus),
    // ADR-146: only an agent in a real chat proposes an agent. The browser mock has no agent chat, so nothing waits.
    agentProposals: {
      list: async () => [],
      approve: async () => {
        throw new Error("The browser mock has no agent proposals.");
      },
      reject: async () => undefined,
    },
    improvements: createImprovementsMock(bus, () => now().getTime(), skills),
    preferences: createPreferencesMock(bus),
    backgrounds: createBackgroundsMock(),
    workspace: { status: async () => ({ available: true }), ...overview.workspace },
    subscribe: bus.subscribe,
  };
  const seedReply: MockSeeds["seedReply"] = (input) =>
    replies.add({
      id: replies.newId(),
      app: input.channel,
      message: input.message,
      text: input.text,
      state: "ready",
      createdAt: iso(),
      ...(input.from === undefined ? {} : { sender: input.from }),
    });
  return { api, seedReply };
}
