import { SOUL_MAX } from "../helpers/agentForm";
import { managerChoices } from "../helpers/orgModel";
import { canMove, LANE_LABEL } from "../helpers/transitions";
import { helperAgentExtras, helperTaskDetails } from "./fixtures/helpers";
import type { HelpersApi, SoulVersion, TaskDetail, TaskEvent } from "./helpersTypes";
import { OrbitApiError } from "./liveHttp";
import type { MockBus } from "./mockBus";
import { orbitNotFound, type MockCollection } from "./mockCollection";
import type { Agent, Id, Task } from "./types";

const CURRENT_SOUL_SAVED_AT = "2026-11-10T09:00:00Z";
const NO_USAGE = { tokensToday: 0, tasksDoneToday: 0, openJobs: 0 };

export interface HelpersMockDeps {
  readonly agents: MockCollection<Agent>;
  readonly tasks: MockCollection<Task>;
  readonly bus: MockBus;
  readonly iso: () => string;
}

/** The extra calls of the Agents and Board pages, on top of the two collections. */
export function createHelpersMock({ agents, tasks, bus, iso }: HelpersMockDeps): HelpersApi {
  let details: ReadonlyArray<TaskDetail> = structuredClone([...helperTaskDetails]);
  // Older soul versions per agent, and the save time of the current version.
  let history: Readonly<Record<Id, ReadonlyArray<SoulVersion>>> = Object.fromEntries(
    Object.entries(helperAgentExtras).map(([id, extra]) => [
      id,
      structuredClone([...extra.history]),
    ]),
  );
  let currentSavedAt: Readonly<Record<Id, string>> = {};
  let counter = 0;

  const agent = (id: Id): Agent => {
    const found = agents.rows().find((row) => row.id === id);
    if (!found) throw orbitNotFound("agents", id);
    return found;
  };
  const task = (id: Id): Task => {
    const found = tasks.rows().find((row) => row.id === id);
    if (!found) throw orbitNotFound("tasks", id);
    return found;
  };
  const detailOf = (id: Id): TaskDetail =>
    details.find((row) => row.taskId === id) ?? {
      taskId: id,
      report: null,
      events: [],
      checkpoints: [],
    };
  const putDetail = (next: TaskDetail) => {
    details = details.some((row) => row.taskId === next.taskId)
      ? details.map((row) => (row.taskId === next.taskId ? next : row))
      : [...details, next];
  };
  const addEvent = (id: Id, kind: TaskEvent["kind"], text: string) => {
    const current = detailOf(id);
    const event: TaskEvent = { id: `ev-new-${++counter}`, at: iso(), kind, text };
    putDetail({ ...current, events: [...current.events, event] });
  };
  const touch = (id: Id, patch: Partial<Task>) =>
    tasks.replace(id, (row) => ({ ...row, ...patch, updatedAt: iso() }));
  const savedAtOf = (id: Id) => currentSavedAt[id] ?? CURRENT_SOUL_SAVED_AT;

  return {
    async soulVersions(agentId) {
      const current = agent(agentId);
      const now: SoulVersion = {
        version: current.soulVersion,
        savedAt: savedAtOf(agentId),
        text: current.soul,
      };
      const older = [...(history[agentId] ?? [])].sort((a, b) => b.version - a.version);
      return [now, ...older];
    },
    async saveSoul(agentId, { text }) {
      const current = agent(agentId);
      if (text.length > SOUL_MAX) throw new OrbitApiError(400, "invalid_input", "The soul is too long");
      if (current.soul === text) throw new Error("Orbit mock: the soul did not change.");
      const old: SoulVersion = {
        version: current.soulVersion,
        savedAt: savedAtOf(agentId),
        text: current.soul,
      };
      const savedAt = iso();
      history = { ...history, [agentId]: [...(history[agentId] ?? []), old] };
      currentSavedAt = { ...currentSavedAt, [agentId]: savedAt };
      const next = agents.replace(agentId, (row) => ({
        ...row,
        soul: text,
        soulVersion: row.soulVersion + 1,
      }));
      return { version: next.soulVersion, savedAt, text };
    },
    async setPaused(agentId, paused) {
      agents.replace(agentId, (row) => ({
        ...row,
        status: paused ? "paused" : row.status === "paused" ? "idle" : row.status,
      }));
    },
    async setReportsTo(agentId, managerId) {
      agent(agentId);
      if (managerId !== null) {
        agent(managerId);
        if (!managerChoices(agents.rows(), agentId).some((row) => row.id === managerId)) {
          throw new Error("Orbit mock: an agent cannot report to itself or to its own reports.");
        }
      }
      agents.replace(agentId, (row) => ({ ...row, reportsTo: managerId }));
    },
    async usage(agentId) {
      agent(agentId);
      const base = helperAgentExtras[agentId]?.usage ?? NO_USAGE;
      const openJobs = tasks
        .rows()
        .filter(
          (row) => row.agentId === agentId && row.state !== "done" && row.state !== "failed",
        ).length;
      return { ...base, openJobs };
    },
    async taskDetail(taskId) {
      task(taskId);
      return detailOf(taskId);
    },
    async moveTask(taskId, to) {
      const from = task(taskId).state;
      if (!canMove(from, to)) {
        throw new Error(`Orbit mock: task "${taskId}" cannot move from ${from} to ${to}.`);
      }
      addEvent(taskId, "state", `Moved from ${LANE_LABEL[from]} to ${LANE_LABEL[to]}`);
      touch(taskId, { state: to });
    },
    async moveTaskFromRun(taskId, to, runStartedAtMs) {
      const { state: from, labels, updatedAt } = task(taskId);
      if (from === "done" && runStartedAtMs !== undefined && runStartedAtMs <= Date.parse(updatedAt)) return;
      if (from === to || (from === "done" && to === "needs-you" && labels.some((label) => label.startsWith("wf:")))) return;
      addEvent(taskId, "state", `Moved from ${LANE_LABEL[from]} to ${LANE_LABEL[to]}`);
      touch(taskId, { state: to });
    },
    async addNote(taskId, text) {
      task(taskId);
      const trimmed = text.trim();
      if (trimmed === "") throw new Error("Orbit mock: a note cannot be empty.");
      addEvent(taskId, "note", trimmed);
      touch(taskId, {});
    },
    async undoCheckpoint(taskId, checkpointId) {
      task(taskId);
      const current = detailOf(taskId);
      const target = current.checkpoints.find((row) => row.id === checkpointId);
      if (!target)
        throw new Error(`Orbit mock: no checkpoint "${checkpointId}" on task "${taskId}".`);
      if (target.undone) return;
      putDetail({
        ...current,
        checkpoints: current.checkpoints.map((row) =>
          row.id === checkpointId ? { ...row, undone: true } : row,
        ),
      });
      addEvent(taskId, "state", `Restored ${target.path}`);
      bus.emit({ area: "tasks", type: "updated", id: taskId });
    },
  };
}
