// The mock of the Improvements area, for a plain browser tab. The mock keeps the rules that the browser can check: approve needs `proposed`,
// revert needs `applied`, and a revert works once. It cannot check "the current text is unchanged": it has no live text.
import { OrbitApiError } from "./liveHttp";
import type { MockCollection } from "./mockCollection";
import type { Skill } from "./types";
import type { Improvement, ImprovementsApi, SkillChange } from "./improvementTypes";
import type { MockBus } from "./mockBus";

const HOUR_MS = 3_600_000;
const LONG_SOUL = Array.from({ length: 60 }, (_, n) => `Rule ${n + 1}: keep answers short and name the file you changed.`).join("\n");

export function improvementFixtures(now: number): ReadonlyArray<Improvement> {
  return [
    {
      id: "00000000-0000-4000-8000-0000000000a1",
      kind: "soul",
      target: "agent-1",
      targetName: "Mira",
      oldText: "## Rules\nNo guessing",
      newText: "## Rules\nNo guessing\nAsk before you delete a file.\n\n## Lessons\nCheck the test output first.",
      why: "Two rated tasks failed after a delete without a question.",
      evidence: ["task-1", "task-2"],
      state: "proposed",
      sourceAgent: "improver",
      appliedVersion: null,
      createdAt: now - HOUR_MS,
      decidedAt: null,
    },
    {
      id: "00000000-0000-4000-8000-0000000000a2",
      kind: "skill",
      target: "own:backend",
      targetName: "Backend",
      oldText: "Use cargo test.",
      newText: "Use cargo test.\nRun cargo clippy before you finish.",
      why: "A task failed lint.",
      evidence: ["task-3"],
      state: "applied",
      sourceAgent: null,
      appliedVersion: null,
      createdAt: now - 2 * HOUR_MS,
      decidedAt: now - 2 * HOUR_MS,
    },
    {
      id: "00000000-0000-4000-8000-0000000000a3",
      kind: "soul",
      target: "agent-2",
      targetName: "Theo",
      oldText: LONG_SOUL,
      newText: `${LONG_SOUL}\nRule 61: say when a task is blocked.`,
      why: "The owner rated a blocked task 1 star without a note.",
      evidence: ["task-4"],
      state: "applied",
      sourceAgent: "improver",
      appliedVersion: 4,
      createdAt: now - 3 * HOUR_MS,
      decidedAt: now - 3 * HOUR_MS,
    },
  ];
}

export function createImprovementsMock(bus: MockBus, now: () => number, skills?: MockCollection<Skill>): ImprovementsApi {
  let nextId = 0;
  let rows: ReadonlyArray<Improvement> = improvementFixtures(now());
  const decide = (id: string, from: Improvement["state"], to: Improvement["state"]): Improvement => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new OrbitApiError(404, "not_found", "no such improvement");
    if (row.state !== from) throw new OrbitApiError(409, "changed_since", `The improvement is ${row.state}, not ${from}.`);
    const next: Improvement = { ...row, state: to, decidedAt: now() };
    rows = rows.map((candidate) => (candidate.id === id ? next : candidate));
    bus.emit({ area: "improvements", type: "updated", id });
    return next;
  };
  const skillChanges = new Map<string, SkillChange>();
  const find = (id: string) => {
    const proposal = skillChanges.get(id);
    if (!proposal || proposal.state !== "proposed") throw new Error("This skill change is no longer pending.");
    return proposal;
  };
  return {
    skillChanges: {
      list: async () => Array.from(skillChanges.values()).filter((row) => row.state === "proposed"),
      async propose(input) {
        const source = skills?.rows().find((skill) => skill.id === input.sourceId);
        const target = skills?.rows().find((skill) => skill.id === input.targetId);
        if (!source || (input.targetId && !target)) throw new Error("Skill unavailable.");
        const proposal: SkillChange = { ...input, id: `mock-skill-change-${++nextId}`, sourceName: source.name, targetName: target?.name ?? null, state: "proposed" };
        skillChanges.set(proposal.id, proposal);
        bus.emit({ area: "improvements", type: "created", id: proposal.id });
        return proposal;
      },
      suggest: async () => ({ count: 0 }),
      async review(id) {
        const proposal = find(id);
        const source = skills?.rows().find((skill) => skill.id === proposal.sourceId);
        const target = skills?.rows().find((skill) => skill.id === proposal.targetId);
        if (!source) throw new Error("Skill unavailable.");
        const mergedBody = target ? (target.body === source.body ? target.body : `${target.body}\n\n${source.body}`) : null;
        return { reviewToken: id, sourceBody: source.body, mergedBody, agents: [], automations: [] };
      },
      async approve(id, reviewToken) {
        if (id !== reviewToken) throw new Error("Review the proposal again.");
        const row: SkillChange = { ...find(id), state: "applied" };
        skillChanges.set(id, row);
        skills?.replace(row.sourceId, (skill) => ({ ...skill, archived: true }));
        bus.emit({ area: "improvements", type: "updated", id });
        return row;
      },
      async reject(id) {
        skillChanges.set(id, { ...find(id), state: "rejected" });
        bus.emit({ area: "improvements", type: "updated", id });
      },
      async restore(id) {
        skills?.replace(id, (skill) => ({ ...skill, archived: false }));
      },
    },
    list: async (state) => rows.filter((row) => state === undefined || row.state === state).toSorted((a, b) => b.createdAt - a.createdAt),
    async propose(input) {
      const row: Improvement = {
        id: `mock-improvement-${++nextId}`, kind: input.kind, target: input.target, targetName: null,
        oldText: input.expectedText, newText: input.text, why: input.why, evidence: [],
        sourceRef: input.sourceRef, sourceAgent: null, appliedVersion: null,
        state: "proposed", createdAt: now(), decidedAt: null,
      };
      rows = [row, ...rows];
      bus.emit({ area: "improvements", type: "created", id: row.id });
      return row;
    },
    approve: async (id) => decide(id, "proposed", "applied"),
    reject: async (id) => decide(id, "proposed", "rejected"),
    revert: async (id) => decide(id, "applied", "reverted"),
  };
}
