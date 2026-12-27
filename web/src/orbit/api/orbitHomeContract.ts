// The part of the OrbitApi contract for the Home dashboard, reply drafts, the local backup and the workspace (ADR-028).
// `defineOrbitContract` calls it, so the mock and the live client both run it. It must pass from any start state: it
// only looks at rows it made itself, and it compares each count with the list that the same client gives.
//
// The two clients differ on purpose, and the contract asks `status()` instead of assuming (and, for the live client, pins
// the honest answer in `expected`): the live service does not know token use or git activity, has no message channel and
// no model to write drafts, and has no local backup server and no workspace.
// A plan and a reply draft have no create call in `OrbitApi` (a planner and a channel writer of later milestones make
// them), so the caller gives `seedReply`.

import { afterEach, describe, expect, it } from "vite-plus/test";

import type { OrbitApi, OrbitChange } from "./orbitApi";

/** The usage line of the brief (ADR-032): new tokens and cached tokens, apart. */
const USAGE_BRIEF = /^Usage: \d+ new tokens and \d+ cached tokens in the last 24 hours\.$/;
const STREAM_OPEN_MS = 300;
const streamOpens = () => new Promise((resolve) => setTimeout(resolve, STREAM_OPEN_MS));
const word = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 8)}`;

export interface SeedReply {
  readonly channel: string;
  readonly from?: string;
  readonly message: string;
  readonly text: string;
}

/** One finished provider turn, put into the usage store as the observer would. Counts only. */
export interface SeedUsage {
  readonly provider: string;
  readonly model: string;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
}

export interface HomeContractOptions {
  /** Only the runner can fail a task in the live store. */
  readonly seedFailedRun?: (taskId: string) => Promise<void>;
  /**
   * Puts a finished turn into the usage store that `makeApi` answers from. The live contract has it (the test server
   * writes through the store). The mock simulates usage and has no such seam, so it leaves this out.
   */
  readonly seedUsage?: (usage: SeedUsage) => Promise<void>;
  /** Puts a draft that waits for the owner into that store. */
  readonly seedReply: (reply: SeedReply) => Promise<{ readonly id: string }>;
  /** What each `status()` must say. The mock has everything. The live service has nothing of it yet. */
  readonly expected: {
    readonly usage: boolean;
    readonly git: boolean;
    readonly channels: boolean;
    readonly drafting: boolean;
    readonly localBackup: boolean;
    readonly workspace: boolean;
  };
}

const AGE = /^(now|\d+ (min|h|d))$/;

export function defineHomeContract(label: string, makeApi: () => OrbitApi | Promise<OrbitApi>, options: HomeContractOptions): void {
  describe(`Home dashboard, reply drafts and not-connected areas contract: ${label}`, () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => {
      for (const clean of cleanups.splice(0).reverse()) await clean().catch(() => undefined);
    });

    /** A failed task. The cleanup removes it. */
    async function failedTask(api: OrbitApi) {
      const task = await api.tasks.create({ title: word("Failed task") });
      cleanups.push(() => api.tasks.remove(task.id));
      if (options.seedFailedRun) await options.seedFailedRun(task.id);
      else await api.tasks.update(task.id, { state: "failed" });
      expect((await api.tasks.get(task.id))?.state).toBe("failed");
      return task;
    }
    /** A draft that waits. The cleanup deletes every draft: this contract makes them all. */
    async function waitingReply(api: OrbitApi, text = word("Draft")) {
      const reply = await options.seedReply({ channel: "Telegram", from: "Mira", message: word("Can you move Friday?"), text });
      cleanups.push(() => api.replies.clear("all"));
      return reply;
    }

    // ---- the Home dashboard ----

    it("says what is real, and every count equals the list that it counts", async () => {
      const api = await makeApi();
      expect(await api.dashboard.status()).toEqual({ usage: options.expected.usage, git: options.expected.git });
      const stats = await api.dashboard.stats();
      const [agents, tasks, workflows, routines, memory, suggestions, replies] = await Promise.all([
        api.agents.list(),
        api.tasks.list(),
        api.workflows.list(),
        api.routines.list(),
        api.memory.list(),
        api.memory.suggestions.list(),
        api.replies.list(),
      ]);
      expect(stats.agents).toBe(agents.length);
      for (const state of ["queued", "running", "held", "done", "failed"] as const) {
        expect(stats.tasks[state], state).toBe(tasks.filter((task) => task.state === state).length);
      }
      expect(stats.tasks.needsYou).toBe(tasks.filter((task) => task.state === "needs-you").length);
      expect(stats.repliesWaiting).toBe(replies.filter((reply) => reply.state === "ready").length);
      expect(stats.needsYou).toBe(stats.tasks.needsYou + stats.tasks.failed + stats.repliesWaiting);
      expect(stats.automations).toEqual({
        workflows: workflows.length,
        workflowsOn: workflows.filter((row) => row.enabled).length,
        routines: routines.length,
        routinesActive: routines.filter((row) => !row.paused).length,
      });
      expect(stats.memory).toEqual({
        facts: memory.filter((item) => item.kind === "fact").length,
        episodes: memory.filter((item) => item.kind === "episode").length,
        notes: memory.filter((item) => item.kind === "note").length,
        suggestionsOpen: suggestions.length,
      });
      expect(stats.runner).toEqual(await api.workflows.runner());
      expect(stats.tasks.doneToday).toBeLessThanOrEqual(stats.tasks.done);
      expect(stats.tasks.failedWeek).toBeLessThanOrEqual(stats.tasks.failed);
    });

    it("never invents usage: it is null when Orbit does not count it, and then git activity is not available either", async () => {
      const api = await makeApi();
      const status = await api.dashboard.status();
      const stats = await api.dashboard.stats();
      expect(stats.usage === null).toBe(!status.usage);
      if (stats.usage) {
        expect(stats.usage.days).toHaveLength(7);
        if (stats.usage.cacheHitRate !== null) {
          expect(stats.usage.cacheHitRate).toBeGreaterThanOrEqual(0);
          expect(stats.usage.cacheHitRate).toBeLessThanOrEqual(1);
        }
        expect(stats.usage.newTokensWeek).toBeGreaterThanOrEqual(stats.usage.newTokensToday);
        expect(stats.usage.cachedTokensWeek).toBeGreaterThanOrEqual(stats.usage.cachedTokensToday);
        expect(stats.usage.days.reduce((sum, day) => sum + day.freshInputTokens + day.outputTokens, 0)).toBe(stats.usage.newTokensWeek);
        expect(stats.usage.days.reduce((sum, day) => sum + day.cachedInputTokens, 0)).toBe(stats.usage.cachedTokensWeek);
        expect(stats.usage.tokenMix.map((part) => part.label)).toEqual(["Fresh input", "Cached input", "Output"]);
        expect(stats.usage.tokenMix.map((part) => part.tokens)).toEqual([
          stats.usage.days.reduce((sum, day) => sum + day.freshInputTokens, 0),
          stats.usage.cachedTokensWeek,
          stats.usage.days.reduce((sum, day) => sum + day.outputTokens, 0),
        ]);
        expect(typeof stats.usage.recorded).toBe("boolean");
        expect(typeof stats.usage.preview).toBe("boolean");
        expect("costWeekUsd" in stats.usage, "tokens only: no money").toBe(false);
      }
      if (status.git) {
        const git = await api.dashboard.git();
        expect(git.commits14).toHaveLength(14);
      } else {
        await expect(api.dashboard.git()).rejects.toMatchObject({ code: "not_available" });
      }
    });

    it("moves its counts when agents and tasks come and go", async () => {
      const api = await makeApi();
      const before = await api.dashboard.stats();
      const agent = await api.agents.create({ name: "Pip", role: "Tester" });
      const task = await api.tasks.create({ title: word("Order paper") });
      const during = await api.dashboard.stats();
      expect(during.agents).toBe(before.agents + 1);
      expect(during.tasks.queued).toBe(before.tasks.queued + 1);
      await api.tasks.remove(task.id);
      await api.agents.remove(agent.id);
      const after = await api.dashboard.stats();
      expect([after.agents, after.tasks.queued]).toEqual([before.agents, before.tasks.queued]);
    });

    it("lists a failed task and a waiting draft in 'needs you', and drops them when they are decided", async () => {
      const api = await makeApi();
      const before = await api.dashboard.stats();
      const failed = await failedTask(api);
      const reply = await waitingReply(api);
      const items = await api.dashboard.needsYou();
      const failedItem = items.find((item) => item.id === failed.id);
      const replyItem = items.find((item) => item.id === reply.id);
      expect(failedItem).toMatchObject({ kind: "failed" });
      expect(replyItem).toMatchObject({ kind: "reply" });
      for (const item of [failedItem!, replyItem!]) {
        expect(item.title.length).toBeGreaterThan(0);
        expect(item.detail.length).toBeGreaterThan(0);
        expect(item.ageLabel).toMatch(AGE);
      }
      const during = await api.dashboard.stats();
      expect(during).toMatchObject({ repliesWaiting: before.repliesWaiting + 1, needsYou: before.needsYou + 2 });
      await api.helpers.moveTask(failed.id, "done");
      await api.replies.insert(reply.id);
      expect((await api.dashboard.needsYou()).some((item) => item.id === failed.id || item.id === reply.id)).toBe(false);
      expect((await api.dashboard.stats()).needsYou).toBe(before.needsYou);
    });

    it("makes a brief from the counts with short lines, and says when usage is not connected", async () => {
      const api = await makeApi();
      const status = await api.dashboard.status();
      const stats = await api.dashboard.stats();
      const brief = await api.dashboard.brief();
      expect(Number.isNaN(Date.parse(brief.generatedAt))).toBe(false);
      expect(brief.lines.length).toBeGreaterThan(2);
      expect(brief.lines.every((line) => line.endsWith(".") && line.length < 90)).toBe(true);
      const first = stats.needsYou === 0 ? "Nothing needs you now." : stats.needsYou === 1 ? "1 item needs you." : `${stats.needsYou} items need you.`;
      expect(brief.lines[0]).toBe(first);
      expect(brief.lines).toContain(`Tasks: ${stats.tasks.queued} queued, ${stats.tasks.running} running, ${stats.tasks.doneToday} done in the last 24 hours.`);
      if (status.usage) {
        // The observer runs: the brief says what was counted, or that nothing was counted yet. Never "not connected".
        expect(brief.lines.some((line) => line === "No usage recorded yet." || USAGE_BRIEF.test(line))).toBe(true);
        expect(brief.lines.includes("Usage: not connected yet.")).toBe(false);
      } else {
        expect(brief.lines.includes("Usage: not connected yet.")).toBe(true);
      }
    });

    it("reports the usage observer and answers a summary for each range with days that add up", async () => {
      const api = await makeApi();
      const status = await api.dashboard.status();
      const observer = await api.dashboard.usageStatus();
      expect(observer.observing).toBe(status.usage);
      for (const key of ["droppedFrames", "parseFailures", "writeFailures"] as const) expect(observer[key]).toBeGreaterThanOrEqual(0);
      expect(observer.since === null).toBe(!observer.observing);
      for (const [range, days] of [["today", 1], ["7d", 7], ["30d", 30]] as const) {
        const summary = await api.dashboard.usageSummary(range);
        expect(summary.range).toBe(range);
        expect(summary.days).toHaveLength(days);
        expect(summary.days.map((day) => day.day)).toEqual([...summary.days.map((day) => day.day)].sort());
        expect(summary.days.reduce((sum, day) => sum + day.totalTokens, 0)).toBe(summary.totals.totalTokens);
        expect(summary.days.reduce((sum, day) => sum + day.events, 0)).toBe(summary.totals.events);
        expect(summary.byProvider.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(summary.totals.totalTokens);
        expect(summary.byModel.reduce((sum, row) => sum + row.totalTokens, 0)).toBe(summary.totals.totalTokens);
        // ADR-032: nothing is counted twice. Input holds the cache reads, so total = fresh + cached + output.
        expect(summary.totals.totalTokens).toBe(summary.totals.freshInputTokens + summary.totals.cacheReadTokens + summary.totals.outputTokens);
        expect(summary.totals.freshInputTokens).toBe(summary.totals.inputTokens - summary.totals.cacheReadTokens);
        expect(summary.totals.cacheReadTokens).toBeLessThanOrEqual(summary.totals.inputTokens);
        expect(summary.retentionDays).toBe(400);
        expect(Number.isNaN(Date.parse(summary.from))).toBe(false);
      }
    });

    it.skipIf(options.seedUsage === undefined)("counts a finished turn: today, the week, the groups and the brief move by exactly its tokens", async () => {
      const api = await makeApi();
      const provider = word("prov").toLowerCase();
      const before = await api.dashboard.stats();
      const beforeToday = await api.dashboard.usageSummary("today");
      await options.seedUsage!({ provider, model: "model-a", input: 1_000, output: 200, cacheRead: 600 });
      const after = await api.dashboard.stats();
      expect(after.usage).not.toBeNull();
      expect(after.usage!.recorded).toBe(true);
      expect(after.usage!.preview).toBe(false);
      // 1 000 input with 600 cache reads and 200 output: 400 fresh + 200 output = 600 new, 600 cached.
      expect(after.usage!.newTokensToday - (before.usage?.newTokensToday ?? 0)).toBe(600);
      expect(after.usage!.newTokensWeek - (before.usage?.newTokensWeek ?? 0)).toBe(600);
      expect(after.usage!.cachedTokensToday - (before.usage?.cachedTokensToday ?? 0)).toBe(600);
      expect(after.usage!.cachedTokensWeek - (before.usage?.cachedTokensWeek ?? 0)).toBe(600);
      const today = await api.dashboard.usageSummary("today");
      expect(today.totals.events - beforeToday.totals.events).toBe(1);
      expect(today.totals.cacheReadTokens - beforeToday.totals.cacheReadTokens).toBe(600);
      expect(today.byProvider.find((row) => row.provider === provider)).toMatchObject({ events: 1, inputTokens: 1_000, outputTokens: 200, freshInputTokens: 400, totalTokens: 1_200, failed: 0 });
      expect(today.byModel.find((row) => row.provider === provider)).toMatchObject({ model: "model-a", totalTokens: 1_200 });
      expect((await api.dashboard.brief()).lines.some((line) => USAGE_BRIEF.test(line))).toBe(true);
    });

    it("shows a failed task as a notice, keeps a dismissed notice away, and refuses an id that is not a notice", async () => {
      const api = await makeApi();
      const failed = await failedTask(api);
      const notices = await api.dashboard.notices();
      const notice = notices.find((row) => /tasks? failed/i.test(row.text));
      expect(notice, "a failed task is a real condition").toBeDefined();
      expect(notice!.dismissed).toBe(false);
      expect(notice!.suggestedFix.length).toBeGreaterThan(0);
      await api.dashboard.dismissNotice(notice!.id);
      expect((await api.dashboard.notices()).some((row) => row.id === notice!.id)).toBe(false);
      await api.dashboard.dismissNotice(notice!.id); // twice is fine
      await expect(api.dashboard.dismissNotice("no-such-notice")).rejects.toThrow();
      // When the task is not failed any more, the condition is gone and nothing of it is left to see.
      await api.helpers.moveTask(failed.id, "done");
      expect((await api.dashboard.notices()).some((row) => /tasks? failed/i.test(row.text) && row.id === notice!.id)).toBe(false);
    });

    it("tells dashboard subscribers when a notice is dismissed", async () => {
      const api = await makeApi();
      await failedTask(api);
      const notice = (await api.dashboard.notices()).find((row) => /tasks? failed/i.test(row.text));
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("dashboard", (change) => changes.push(change));
      try {
        await streamOpens();
        await api.dashboard.dismissNotice(notice!.id);
        await expect.poll(() => changes.filter((change) => change.type === "updated").length, { timeout: 3_000 }).toBeGreaterThan(0);
      } finally {
        stop();
      }
    });

    // ---- reply drafts ----

    it("says whether a channel exists and a model can draft, and the list is empty without a draft", async () => {
      const api = await makeApi();
      expect(await api.replies.status()).toEqual({ channels: options.expected.channels, drafting: options.expected.drafting });
      if (!options.expected.drafting) expect(await api.replies.list()).toEqual([]);
    });

    it("keeps a draft that waits, edits it, inserts it once and gives the text back", async () => {
      const api = await makeApi();
      const reply = await waitingReply(api, "Friday works.");
      const listed = (await api.replies.list()).find((row) => row.id === reply.id)!;
      expect(listed).toMatchObject({ app: "Telegram", sender: "Mira", text: "Friday works.", state: "ready" });
      expect(listed.message.length).toBeGreaterThan(0);
      const edited = await api.replies.edit(reply.id, "Friday is fine for me.");
      expect(edited).toMatchObject({ id: reply.id, text: "Friday is fine for me.", state: "ready" });
      await expect(api.replies.edit(reply.id, "   ")).rejects.toThrow();
      const inserted = await api.replies.insert(reply.id);
      expect(inserted).toMatchObject({ id: reply.id, state: "inserted", text: "Friday is fine for me." });
      expect((await api.replies.list()).find((row) => row.id === reply.id)?.state).toBe("inserted");
      // A decided draft cannot change again.
      await expect(api.replies.insert(reply.id)).rejects.toThrow();
      await expect(api.replies.dismiss(reply.id)).rejects.toThrow();
      await expect(api.replies.edit(reply.id, "late")).rejects.toThrow();
    });

    it("dismisses a draft once, and refuses an unknown draft", async () => {
      const api = await makeApi();
      const reply = await waitingReply(api);
      expect((await api.replies.dismiss(reply.id)).state).toBe("cancelled");
      await expect(api.replies.dismiss(reply.id)).rejects.toThrow();
      await expect(api.replies.insert(reply.id)).rejects.toThrow();
      await expect(api.replies.insert("00000000-0000-4000-8000-000000000000")).rejects.toThrow();
      await expect(api.replies.dismiss("00000000-0000-4000-8000-000000000000")).rejects.toThrow();
    });

    it("clears decided drafts for good and keeps the drafts that wait", async () => {
      const api = await makeApi();
      const waiting = await waitingReply(api);
      const inserted = await waitingReply(api);
      const dismissed = await waitingReply(api);
      await api.replies.insert(inserted.id);
      await api.replies.dismiss(dismissed.id);
      await api.replies.clear("decided");
      const ids = (await api.replies.list()).map((row) => row.id);
      expect(ids).toContain(waiting.id);
      expect(ids).not.toContain(inserted.id);
      expect(ids).not.toContain(dismissed.id);
      await api.replies.clear("all");
      expect((await api.replies.list()).some((row) => row.id === waiting.id)).toBe(false);
    });

    it("writes a draft with a model only when a model exists, and says so otherwise", async () => {
      const api = await makeApi();
      const status = await api.replies.status();
      if (status.drafting) return; // the mock simulates a model: its own tests cover the drafting states
      await expect(api.replies.draft({ app: "Mail", message: "Hello" })).rejects.toMatchObject({ code: "not_available" });
      await expect(api.replies.regenerate("00000000-0000-4000-8000-000000000000", "brief")).rejects.toMatchObject({ code: "not_available" });
    });

    it("tells reply subscribers about a new, a decided and a cleared draft", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("replies", (change) => changes.push(change));
      try {
        await streamOpens();
        const reply = await waitingReply(api);
        await api.replies.insert(reply.id);
        await api.replies.clear("decided");
        await expect.poll(() => changes.map((change) => change.type), { timeout: 3_000 }).toEqual(expect.arrayContaining(["created", "updated", "deleted"]));
      } finally {
        stop();
      }
    });

    // ---- areas with no real source yet ----

    it("says whether the local backup and the workspace exist, and refuses every other call when they do not", async () => {
      const api = await makeApi();
      expect(await api.localBackup.status()).toEqual({ available: options.expected.localBackup });
      const workspace = await api.workspace.status();
      expect(workspace.available).toBe(options.expected.workspace);
      if (!options.expected.localBackup) {
        for (const call of [() => api.localBackup.get(), () => api.localBackup.clear(), () => api.localBackup.send("hi"), () => api.localBackup.check()]) {
          await expect(call()).rejects.toMatchObject({ code: "not_available" });
        }
      }
      if (!options.expected.workspace) {
        await expect(api.workspace.get("any-project")).rejects.toMatchObject({ code: "not_available" });
      }
      // A read-only workspace (ADR-089) can be read and never written.
      if (!options.expected.workspace || workspace.readOnly === true) {
        await expect(api.workspace.commit("any-project", "message")).rejects.toMatchObject({ code: "not_available" });
      }
    });
  });
}
