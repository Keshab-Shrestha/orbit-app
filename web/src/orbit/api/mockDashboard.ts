// The mock of the Home dashboard. Like the live service (ADR-028), it derives counts, "needs you", the brief and the notices
// from its own rows, so the shared contract can check them. Only usage and git activity are simulated numbers: the mock
// says they exist (`status()`) and marks usage as `preview`. The live service counts real turns (ADR-030).

import { gitFixture, simulatedSplit, usageFixture } from "./fixtures";
import type { MockBus } from "./mockBus";
import type { MockCollection } from "./mockCollection";
import { orbitNotFound } from "./mockCollection";
import type { OrbitApi } from "./orbitApi";
import type { MemoryApi } from "./knowledgeTypes";
import type {
  Agent,
  DashboardStats,
  NeedsYouItem,
  Notice,
  ReplyDraft,
  Routine,
  Task,
  UsageBucket,
  UsageRange,
  UsageSummary,
  Workflow,
} from "./types";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Same limit as the Rust core. */
const NEEDS_YOU_LIMIT = 20;

/** `now`, `5 min`, `3 h`, `2 d`. The same four forms as the Rust core. */
export function ageLabel(nowMs: number, thenMs: number): string {
  const minutes = Math.floor(Math.max(0, nowMs - thenMs) / MINUTE_MS);
  if (minutes === 0) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} d`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const RANGE_DAYS: Record<UsageRange, number> = { today: 1, "7d": 7, "30d": 30 };

/** Simulated totals for one day of the fixture: 90% of the tokens are input, a third as much is written to the cache. */
function simulatedDay(day: string, tokens: number, cacheReadTokens: number, runs: number): UsageBucket {
  const { input, output, fresh } = simulatedSplit(tokens, cacheReadTokens);
  return {
    day,
    events: runs,
    failed: 0,
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens,
    cacheWriteTokens: Math.round(cacheReadTokens / 3),
    freshInputTokens: fresh,
    totalTokens: fresh + cacheReadTokens + output,
  };
}

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** A usage summary made from the simulated week. Days before the fixture are empty. */
function simulatedSummary(range: UsageRange, tzOffsetMin: number, nowMs: number): UsageSummary {
  const week = usageFixture.days.map((d) =>
    simulatedDay(d.day, d.freshInputTokens + d.cachedInputTokens + d.outputTokens, d.cachedInputTokens, d.runs),
  );
  const last = week[week.length - 1]!.day;
  const count = RANGE_DAYS[range];
  const days = Array.from({ length: count }, (_, i) => {
    const day = addDays(last, i - (count - 1));
    return week.find((d) => d.day === day) ?? simulatedDay(day, 0, 0, 0);
  });
  const sum = (key: "events" | "failed" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "freshInputTokens" | "totalTokens") =>
    days.reduce((total, d) => total + d[key], 0);
  const totals = {
    events: sum("events"),
    failed: 0,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cacheReadTokens: sum("cacheReadTokens"),
    cacheWriteTokens: sum("cacheWriteTokens"),
    freshInputTokens: sum("freshInputTokens"),
    totalTokens: sum("totalTokens"),
  };
  const part = (share: number) => ({
    events: Math.round(totals.events * share),
    failed: 0,
    inputTokens: Math.round(totals.inputTokens * share),
    outputTokens: Math.round(totals.outputTokens * share),
    cacheReadTokens: Math.round(totals.cacheReadTokens * share),
    cacheWriteTokens: Math.round(totals.cacheWriteTokens * share),
    freshInputTokens: Math.round(totals.freshInputTokens * share),
    totalTokens: Math.round(totals.totalTokens * share),
  });
  return {
    range,
    tzOffsetMin,
    from: `${days[0]!.day}T00:00:00.000Z`,
    to: new Date(nowMs).toISOString(),
    totals,
    byProvider: [
      { provider: "claude", ...part(0.7) },
      { provider: "codex", ...part(0.3) },
    ],
    byModel: [
      { provider: "claude", model: "sonnet", ...part(0.7) },
      { provider: "codex", model: "gpt", ...part(0.3) },
    ],
    days,
    retentionDays: 400,
  };
}

export interface DashboardMockDeps {
  readonly bus: MockBus;
  readonly now: () => Date;
  readonly agents: MockCollection<Agent>;
  readonly tasks: MockCollection<Task>;
  readonly replies: MockCollection<ReplyDraft>;
  readonly workflows: MockCollection<Workflow>;
  readonly routines: MockCollection<Routine>;
  readonly memory: MemoryApi;
}

const isWaiting = (reply: ReplyDraft) => reply.state === "ready";

export function createDashboardMock(deps: DashboardMockDeps): OrbitApi["dashboard"] {
  const { bus, now } = deps;
  const dismissed = new Set<string>();

  const stats = async (): Promise<DashboardStats> => {
    const nowMs = now().getTime();
    const tasks = deps.tasks.rows();
    const count = (state: Task["state"]) => tasks.filter((task) => task.state === state).length;
    const since = (state: Task["state"], ms: number) =>
      tasks.filter((task) => task.state === state && Date.parse(task.updatedAt) >= nowMs - ms).length;
    const facts = await deps.memory.list();
    const suggestions = await deps.memory.suggestions.list();
    const repliesWaiting = deps.replies.rows().filter(isWaiting).length;
    const taskCounts = {
      queued: count("queued"),
      running: count("running"),
      needsYou: count("needs-you"),
      held: count("held"),
      done: count("done"),
      failed: count("failed"),
      doneToday: since("done", DAY_MS),
      failedWeek: since("failed", 7 * DAY_MS),
    };
    return {
      agents: deps.agents.rows().length,
      tasks: taskCounts,
      repliesWaiting,
      needsYou: taskCounts.needsYou + taskCounts.failed + repliesWaiting,
      automations: {
        workflows: deps.workflows.rows().length,
        workflowsOn: deps.workflows.rows().filter((row) => row.enabled).length,
        routines: deps.routines.rows().length,
        routinesActive: deps.routines.rows().filter((row) => !row.paused).length,
      },
      memory: {
        facts: facts.filter((fact) => fact.kind === "fact").length,
        episodes: facts.filter((fact) => fact.kind === "episode").length,
        notes: facts.filter((fact) => fact.kind === "note").length,
        suggestionsOpen: suggestions.length,
      },
      runner: { available: true },
      usage: structuredClone(usageFixture),
    };
  };

  const needsYou = async (): Promise<ReadonlyArray<NeedsYouItem & { at: number }>> => {
    const nowMs = now().getTime();
    const items: Array<NeedsYouItem & { at: number }> = [];
    for (const task of deps.tasks.rows()) {
      if (task.state !== "needs-you" && task.state !== "failed") continue;
      const at = Date.parse(task.updatedAt);
      items.push({
        id: task.id,
        kind: task.state === "failed" ? "failed" : "approval",
        title: task.title,
        detail: task.state === "failed" ? "This task failed." : "This task waits for your yes.",
        ageLabel: ageLabel(nowMs, at),
        at,
      });
    }
    for (const reply of deps.replies.rows().filter(isWaiting)) {
      const at = Date.parse(reply.createdAt);
      items.push({
        id: reply.id,
        kind: "reply",
        title: reply.sender ? `Reply to ${reply.sender}` : `Reply on ${reply.app}`,
        detail: "A draft is ready to review.",
        ageLabel: ageLabel(nowMs, at),
        at,
      });
    }
    return items.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, NEEDS_YOU_LIMIT);
  };

  const allNotices = async (): Promise<ReadonlyArray<Notice>> => {
    const s = await stats();
    const out: Notice[] = [];
    if (s.tasks.failed > 0) {
      const n = s.tasks.failed;
      out.push({
        id: `tasks-failed:${n}`,
        text: n === 1 ? "1 task failed." : `${n} tasks failed.`,
        numbers: `${n} failed, ${s.tasks.failedWeek} failed in the last 7 days`,
        suggestedFix: "Open the Board. Look at each failed task. Move it to Queued to try again, or to Done.",
        dismissed: false,
      });
    }
    return out;
  };

  return {
    status: async () => ({ usage: true, git: true }),
    stats,
    usageStatus: async () => ({ available: true, observing: true, droppedFrames: 0, parseFailures: 0, writeFailures: 0, since: now().toISOString() }),
    usageSummary: async (range) => simulatedSummary(range, 0, now().getTime()),
    needsYou: async () => (await needsYou()).map(({ at: _at, ...item }) => item),
    async brief() {
      const s = await stats();
      const lines = [
        s.needsYou === 0 ? "Nothing needs you now." : s.needsYou === 1 ? "1 item needs you." : `${s.needsYou} items need you.`,
        `Tasks: ${s.tasks.queued} queued, ${s.tasks.running} running, ${s.tasks.doneToday} done in the last 24 hours.`,
      ];
      const a = s.automations;
      lines.push(
        `Automations: ${plural(a.workflows, "flow", "flows")} (${a.workflowsOn} on), ${plural(a.routines, "routine", "routines")} (${a.routinesActive} active).`,
        `Memory: ${plural(s.memory.facts, "fact", "facts")}, ${plural(s.memory.notes, "note", "notes")}, ${plural(s.memory.episodes, "kept chat", "kept chats")}.`,
        // Simulated, like the numbers of the page. The live brief says "No usage recorded yet." until a turn is kept.
        `Usage: ${s.usage?.newTokensToday ?? 0} new tokens and ${s.usage?.cachedTokensToday ?? 0} cached tokens in the last 24 hours.`,
      );
      return { generatedAt: now().toISOString(), lines };
    },
    notices: async () => (await allNotices()).filter((notice) => !dismissed.has(notice.id)),
    async dismissNotice(id) {
      if (!(await allNotices()).some((notice) => notice.id === id)) throw orbitNotFound("dashboard", id);
      dismissed.add(id);
      bus.emit({ area: "dashboard", type: "updated", id });
    },
    git: async () => structuredClone(gitFixture),
  };
}
