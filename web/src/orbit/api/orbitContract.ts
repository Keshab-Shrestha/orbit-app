// @effect-diagnostics nodeBuiltinImport:off - contract fixtures use synchronous Node filesystem and child-process APIs.
// One suite of assertions for the parts of OrbitApi that the live client replaces: agents, tasks, the
// Agents and Board helper calls, memory, brain (here), workflows, routines and plans (orbitAutomationsContract.ts), projects, skills,
// hub and plugins (orbitLibraryContract.ts), and the Home dashboard, reply drafts and the not-connected areas (orbitHomeContract.ts). The mock and the live client both run it, so they cannot drift apart.
// It must pass from any start state (the mock has fixtures, the live store starts empty): it only
// looks at rows it made itself.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import type { OrbitApi, OrbitChange } from "./orbitApi";
import { defineAutomationsContract, type AutomationsContractOptions } from "./orbitAutomationsContract";
import { defineHomeContract, type HomeContractOptions } from "./orbitHomeContract";
import { defineLibraryContract } from "./orbitLibraryContract";
import { defineBackgroundsContract } from "./orbitBackgroundsContract";
import { definePreferencesContract } from "./orbitPreferencesContract";

const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const SOUL = "## Personality\nWarm\n\n## Rules\nNo guessing";

/** A word that no other test and no fixture uses, made of letters and digits so the live search finds it. */
/**
 * The live event stream opens after `subscribe` returns. A change that commits before it opens is not sent: the page
 * loads all data when the stream says `ready`. A test that counts notices waits this long first.
 */
const STREAM_OPEN_MS = 300;
const streamOpens = () => new Promise((resolve) => setTimeout(resolve, STREAM_OPEN_MS));

const uniqueWord = (prefix: string) => `${prefix}${Math.random().toString(36).slice(2, 10)}`;

const sourceOf = async (api: OrbitApi, id: string) => {
  const found = (await api.brain.graph()).sources.find((row) => row.id === id);
  if (!found) throw new Error("the source is gone");
  return found;
};

export function defineOrbitContract(
  label: string,
  makeApi: () => OrbitApi | Promise<OrbitApi>,
  automations: AutomationsContractOptions & HomeContractOptions,
): void {
  defineAutomationsContract(label, makeApi, automations);
  defineLibraryContract(label, makeApi);
  defineHomeContract(label, makeApi, automations);
  definePreferencesContract(label, makeApi);
  defineBackgroundsContract(label, makeApi);
  describe(`OrbitApi contract: ${label}`, () => {
    // A real folder for the source tests (the live service checks that it exists). The real path, so a link in it does not matter.
    // Made in `beforeAll`, so a skipped suite makes no folder.
    let folder = "";
    beforeAll(() => {
      folder = realpathSync(mkdtempSync(join(tmpdir(), "orbit-contract-")));
    });
    afterAll(() => rmSync(folder, { recursive: true, force: true }));

    // Rows made by a test go away after it, so the next test starts from the same state.
    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => {
      for (const clean of cleanups.splice(0).reverse()) await clean().catch(() => undefined);
    });

    async function newAgent(api: OrbitApi, name = "Pip") {
      const agent = await api.agents.create({ name, role: "Tester" });
      cleanups.push(() => api.agents.remove(agent.id));
      return agent;
    }
    async function newTask(api: OrbitApi, title = "Order paper", agentId?: string) {
      const task = await api.tasks.create({ title, ...(agentId === undefined ? {} : { agentId }) });
      cleanups.push(() => api.tasks.remove(task.id));
      return task;
    }

    it("round-trips an agent with the documented defaults", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      expect(agent).toMatchObject({
        name: "Pip",
        role: "Tester",
        status: "idle",
        model: null,
        reportsTo: null,
        tier: "agent",
        department: null,
        maxRuns: 3,
        soulVersion: 1,
        browser: false,
        folderGrants: [],
        skillIds: [],
        createdBy: "owner",
      });
      expect(agent.soul).toBe("");
      expect(agent).not.toHaveProperty("kit");
      expect(await api.agents.get(agent.id)).toEqual(agent);
      expect((await api.agents.list()).some((row) => row.id === agent.id)).toBe(true);
      const updated = await api.agents.update(agent.id, { role: "QA", model: "m-1" });
      expect(updated).toMatchObject({ id: agent.id, role: "QA", model: "m-1", name: "Pip" });
      expect(await api.agents.get(agent.id)).toEqual(updated);
      await api.agents.remove(agent.id);
      expect(await api.agents.get(agent.id)).toBeNull();
      expect((await api.agents.list()).some((row) => row.id === agent.id)).toBe(false);
    });

    it("lists in the order rows were made", async () => {
      const api = await makeApi();
      const first = await newAgent(api, "First");
      const second = await newAgent(api, "Second");
      const ids = (await api.agents.list()).map((row) => row.id);
      expect(ids.indexOf(first.id)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
    });

    it("rejects an unknown id for update, remove and the helper calls; get answers null", async () => {
      const api = await makeApi();
      expect(await api.agents.get(UNKNOWN_ID)).toBeNull();
      expect(await api.tasks.get(UNKNOWN_ID)).toBeNull();
      await expect(api.agents.update(UNKNOWN_ID, { role: "x" })).rejects.toThrow();
      await expect(api.agents.remove(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.tasks.update(UNKNOWN_ID, { title: "x" })).rejects.toThrow();
      await expect(api.tasks.remove(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.helpers.soulVersions(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.helpers.usage(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.helpers.taskDetail(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.helpers.moveTask(UNKNOWN_ID, "held")).rejects.toThrow();
      await expect(api.helpers.addNote(UNKNOWN_ID, "x")).rejects.toThrow();
    });

    it("adds a soul version on every save and refuses a save that changes nothing", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const v2 = await api.helpers.saveSoul(agent.id, { text: SOUL });
      expect(v2).toMatchObject({ version: 2, text: SOUL });
      expect(typeof v2.savedAt).toBe("string");
      await expect(api.helpers.saveSoul(agent.id, { text: SOUL })).rejects.toThrow();
      const v3 = await api.helpers.saveSoul(agent.id, { text: `${SOUL}\n\n## Lessons\nCheck twice` });
      expect(v3.version).toBe(3);
      const versions = await api.helpers.soulVersions(agent.id);
      expect(versions.map((v) => v.version)).toEqual([3, 2, 1]);
      expect(versions[1]?.text).toBe(SOUL);
      expect(versions[2]?.text).toBe("");
      const now = await api.agents.get(agent.id);
      expect(now).toMatchObject({ soulVersion: 3, soul: `${SOUL}\n\n## Lessons\nCheck twice` });
    });

    it("pauses and resumes an agent", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      await api.helpers.setPaused(agent.id, true);
      expect((await api.agents.get(agent.id))?.status).toBe("paused");
      await api.helpers.setPaused(agent.id, false);
      expect((await api.agents.get(agent.id))?.status).toBe("idle");
    });

    it("sets and clears a manager, and refuses a loop", async () => {
      const api = await makeApi();
      const boss = await newAgent(api, "Boss");
      const worker = await newAgent(api, "Worker");
      await api.helpers.setReportsTo(worker.id, boss.id);
      expect((await api.agents.get(worker.id))?.reportsTo).toBe(boss.id);
      await expect(api.helpers.setReportsTo(boss.id, worker.id)).rejects.toThrow();
      await expect(api.helpers.setReportsTo(boss.id, boss.id)).rejects.toThrow();
      await api.helpers.setReportsTo(worker.id, null);
      expect((await api.agents.get(worker.id))?.reportsTo).toBeNull();
    });

    it("saves tier, department and manager in one update", async () => {
      const api = await makeApi();
      const boss = await newAgent(api, "Boss");
      const worker = await newAgent(api, "Worker");
      const manager = await api.agents.update(worker.id, { tier: "manager", department: "Security", reportsTo: boss.id });
      expect(manager).toMatchObject({ tier: "manager", department: "Security", reportsTo: boss.id });
      expect(await api.agents.get(worker.id)).toEqual(manager);
      expect((await api.agents.update(worker.id, { department: null })).department).toBeNull();
    });

    it("saves maxRuns from 1 to 10 and refuses other values with invalid_input", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      expect((await api.agents.update(agent.id, { maxRuns: 10 })).maxRuns).toBe(10);
      expect((await api.agents.update(agent.id, { maxRuns: 1 })).maxRuns).toBe(1);
      for (const bad of [0, 11, 2.5]) {
        await expect(api.agents.update(agent.id, { maxRuns: bad })).rejects.toMatchObject({ code: "invalid_input" });
      }
      expect((await api.agents.get(agent.id))?.maxRuns).toBe(1);
    });

    it("allows one CEO and refuses a second with the code ceo_exists", async () => {
      const api = await makeApi();
      const first = await newAgent(api, "First");
      const second = await newAgent(api, "Second");
      const existing = (await api.agents.list()).find((row) => row.tier === "ceo" && row.id !== first.id);
      if (existing) await api.agents.update(existing.id, { tier: "agent" });
      await api.agents.update(first.id, { tier: "ceo" });
      await expect(api.agents.update(second.id, { tier: "ceo" })).rejects.toMatchObject({
        code: "ceo_exists",
        message: "Only one agent can be the CEO",
      });
      expect((await api.agents.get(second.id))?.tier).toBe("agent");
      await api.agents.update(first.id, { tier: "agent" });
      await api.agents.update(second.id, { tier: "ceo" });
    });

    it("round-trips a task that starts queued", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const task = await api.tasks.create({ title: "Order paper", detail: "A4, 5 reams", agentId: agent.id, labels: ["office"] });
      cleanups.push(() => api.tasks.remove(task.id));
      expect(task).toMatchObject({
        title: "Order paper",
        detail: "A4, 5 reams",
        agentId: agent.id,
        state: "queued",
        labels: ["office"],
        planId: null,
        rating: null,
        ratingNote: null,
      });
      expect(Date.parse(task.createdAt)).not.toBeNaN();
      expect(await api.tasks.get(task.id)).toEqual(task);
      const updated = await api.tasks.update(task.id, { title: "Order A4", rating: 4 });
      expect(updated).toMatchObject({ id: task.id, title: "Order A4", rating: 4, state: "queued" });
      expect(Date.parse(updated.updatedAt)).toBeGreaterThanOrEqual(Date.parse(task.createdAt));
      await api.tasks.remove(task.id);
      expect(await api.tasks.get(task.id)).toBeNull();
    });

    it("saves a rating and its note in one call, clears them with null, and refuses bad values", async () => {
      const api = await makeApi();
      const task = await newTask(api);
      const rated = await api.tasks.update(task.id, { rating: 2, ratingNote: "  Missed the deadline  " });
      expect(rated).toMatchObject({ rating: 2, ratingNote: "Missed the deadline" });
      expect(await api.tasks.get(task.id)).toMatchObject({ rating: 2, ratingNote: "Missed the deadline" });
      expect(await api.tasks.update(task.id, { rating: 5 })).toMatchObject({ rating: 5, ratingNote: "Missed the deadline" });
      expect(await api.tasks.update(task.id, { rating: null, ratingNote: null })).toMatchObject({ rating: null, ratingNote: null });
      for (const bad of [0, 6, 2.5]) {
        await expect(api.tasks.update(task.id, { rating: bad })).rejects.toMatchObject({ code: "invalid_input" });
      }
      await expect(api.tasks.update(task.id, { ratingNote: "a".repeat(501) })).rejects.toMatchObject({ code: "invalid_input" });
      expect((await api.tasks.update(task.id, { ratingNote: "a".repeat(500) })).ratingNote).toHaveLength(500);
    });

    it("moves a task between lanes by the rules and logs each move", async () => {
      const api = await makeApi();
      const task = await newTask(api);
      await api.helpers.moveTask(task.id, "held");
      expect((await api.tasks.get(task.id))?.state).toBe("held");
      await expect(api.helpers.moveTask(task.id, "running")).rejects.toThrow();
      await expect(api.helpers.moveTask(task.id, "failed")).rejects.toThrow();
      expect((await api.tasks.get(task.id))?.state).toBe("held");
      await api.helpers.moveTask(task.id, "queued");
      await api.helpers.moveTask(task.id, "done");
      await api.helpers.moveTask(task.id, "queued");
      const detail = await api.helpers.taskDetail(task.id);
      const moves = detail.events.filter((e) => e.kind === "state").map((e) => e.text);
      expect(moves).toEqual([
        "Moved from Queued to Quiet",
        "Moved from Quiet to Queued",
        "Moved from Queued to Done",
        "Moved from Done to Queued",
      ]);
    });

    it("keeps a note in the task log and refuses an empty note", async () => {
      const api = await makeApi();
      const task = await newTask(api);
      const before = await api.helpers.taskDetail(task.id);
      expect(before).toMatchObject({ taskId: task.id, report: null, checkpoints: [] });
      await api.helpers.addNote(task.id, "  call the supplier  ");
      await expect(api.helpers.addNote(task.id, "   ")).rejects.toThrow();
      const after = await api.helpers.taskDetail(task.id);
      const notes = after.events.filter((e) => e.kind === "note");
      expect(notes.map((e) => e.text)).toEqual(["call the supplier"]);
      expect(typeof notes[0]?.id).toBe("string");
    });

    it("counts the open tasks of an agent", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const one = await newTask(api, "One", agent.id);
      await newTask(api, "Two", agent.id);
      const usage = await api.helpers.usage(agent.id);
      expect(usage.openJobs).toBe(2);
      expect(usage.tokensToday).toBeGreaterThanOrEqual(0);
      await api.helpers.moveTask(one.id, "done");
      expect((await api.helpers.usage(agent.id)).openJobs).toBe(1);
    });

    it("tells subscribers about created, updated and deleted rows", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("tasks", (change) => changes.push(change));
      try {
        await streamOpens();
        const task = await newTask(api, "Watched");
        await api.tasks.update(task.id, { title: "Watched twice" });
        await api.tasks.remove(task.id);
        const seen = (type: string) => changes.some((c) => c.area === "tasks" && c.type === type && c.id === task.id);
        await expect.poll(() => seen("created") && seen("updated") && seen("deleted"), { timeout: 5_000 }).toBe(true);
        expect(changes.every((c) => c.area === "tasks")).toBe(true);
      } finally {
        stop();
      }
    });

    it("stops telling a subscriber after it unsubscribes", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("agents", (change) => changes.push(change));
      await streamOpens();
      const first = await newAgent(api, "Loud");
      await expect.poll(() => changes.some((c) => c.id === first.id), { timeout: 5_000 }).toBe(true);
      stop();
      const count = changes.length;
      await newAgent(api, "Quiet");
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(changes.length).toBe(count);
    });

    // ---- memory ----

    async function newFact(api: OrbitApi, text: string, kind: "fact" | "note" = "fact") {
      const fact = await api.memory.add({ text, kind });
      cleanups.push(() => api.memory.forget(fact.id));
      return fact;
    }

    it("keeps, edits and forgets a fact, and forgetting is final", async () => {
      const api = await makeApi();
      const word = uniqueWord("mina");
      const fact = await newFact(api, word);
      expect(fact).toMatchObject({ kind: "fact", text: word, source: "you told me" });
      expect(Date.parse(fact.createdAt)).not.toBeNaN();
      expect((await api.memory.list()).find((row) => row.id === fact.id)).toEqual(fact);
      const edited = await api.memory.edit(fact.id, `${word}-edited`);
      expect(edited).toMatchObject({ id: fact.id, text: `${word}-edited`, createdAt: fact.createdAt });
      expect((await api.memory.list()).find((row) => row.id === fact.id)?.text).toBe(`${word}-edited`);
      await api.memory.forget(fact.id);
      expect((await api.memory.list()).some((row) => row.id === fact.id)).toBe(false);
      await expect(api.memory.forget(fact.id)).rejects.toThrow();
      await expect(api.memory.edit(fact.id, "back again")).rejects.toThrow();
    });

    it("keeps a note with its own source, and refuses empty, long and unknown input", async () => {
      const api = await makeApi();
      const note = await api.memory.add({ text: "A note to keep", kind: "note", source: "Chat: Contract" });
      cleanups.push(() => api.memory.forget(note.id));
      expect(note).toMatchObject({ kind: "note", source: "Chat: Contract" });
      await expect(api.memory.add({ text: "   " })).rejects.toThrow();
      await expect(api.memory.add({ text: "x".repeat(2001) })).rejects.toThrow();
      await expect(api.memory.edit(note.id, "  ")).rejects.toThrow();
      await expect(api.memory.edit(UNKNOWN_ID, "x")).rejects.toThrow();
      await expect(api.memory.forget(UNKNOWN_ID)).rejects.toThrow();
    });

    it("keeps a chat as an episode and counts it", async () => {
      const api = await makeApi();
      const before = (await api.memory.status()).keptChats;
      const episode = await api.memory.keepChat("Menu redesign");
      cleanups.push(() => api.memory.forget(episode.id));
      expect(episode).toMatchObject({ kind: "episode", source: "Chat: Menu redesign" });
      expect(episode.text).toContain("Menu redesign");
      const status = await api.memory.status();
      expect(status.keptChats).toBe(before + 1);
      expect(status.indexing).toBe(false);
    });

    it("clears one kind and leaves the others", async () => {
      const api = await makeApi();
      const fact = await newFact(api, "Stays when episodes go");
      await api.memory.keepChat("Goes");
      await api.memory.clear("episode");
      const rows = await api.memory.list();
      expect(rows.some((row) => row.kind === "episode")).toBe(false);
      expect(rows.some((row) => row.id === fact.id)).toBe(true);
    });

    it("has a list of open suggestions and refuses an unknown one", async () => {
      const api = await makeApi();
      expect(Array.isArray(await api.memory.suggestions.list())).toBe(true);
      await expect(api.memory.suggestions.accept(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.memory.suggestions.deny(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.memory.suggestions.undo(UNKNOWN_ID)).rejects.toThrow();
    });

    it("tells memory subscribers about created, updated and deleted items", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("memory", (change) => changes.push(change));
      try {
        await streamOpens();
        const fact = await newFact(api, "Watched fact");
        await api.memory.edit(fact.id, "Watched fact, edited");
        await api.memory.forget(fact.id);
        const seen = (type: string) => changes.some((c) => c.area === "memory" && c.type === type && c.id === fact.id);
        await expect.poll(() => seen("created") && seen("updated") && seen("deleted"), { timeout: 5_000 }).toBe(true);
      } finally {
        stop();
      }
    });

    // ---- brain ----

    async function newNote(api: OrbitApi, title: string, body: string) {
      const note = await api.brain.saveNote({ title, body });
      cleanups.push(() => api.brain.deleteNote(note.id));
      return note;
    }

    it("saves, edits, finds and deletes a note", async () => {
      const api = await makeApi();
      const word = uniqueWord("quokka");
      const note = await newNote(api, uniqueWord("Note"), `About the ${word}.`);
      expect(note).toMatchObject({ kind: "note", body: `About the ${word}.` });
      expect(Date.parse(note.updatedAt)).not.toBeNaN();
      expect((await api.brain.graph()).nodes.find((node) => node.id === note.id)).toEqual(note);
      expect((await api.brain.search(word)).map((node) => node.id)).toEqual([note.id]);
      const next = uniqueWord("wombat");
      const edited = await api.brain.saveNote({ id: note.id, title: note.title, body: `Now about the ${next}.` });
      expect(edited).toMatchObject({ id: note.id, title: note.title, kind: "note" });
      expect(await api.brain.search(word)).toEqual([]);
      expect((await api.brain.search(next)).map((node) => node.id)).toEqual([note.id]);
      await api.brain.deleteNote(note.id);
      expect(await api.brain.search(next)).toEqual([]);
      expect((await api.brain.graph()).nodes.some((node) => node.id === note.id)).toBe(false);
      await expect(api.brain.deleteNote(note.id)).rejects.toThrow();
      await expect(api.brain.saveNote({ id: UNKNOWN_ID, title: "x", body: "y" })).rejects.toThrow();
    });

    it("draws an edge for a [[link]] that is dashed until the target note exists", async () => {
      const api = await makeApi();
      const target = uniqueWord("Target");
      const from = await newNote(api, uniqueWord("From"), `Read [[${target}]] next.`);
      const ghost = (await api.brain.graph()).edges.find((e) => e.from === from.id);
      expect(ghost).toMatchObject({ to: null, targetTitle: target, resolved: false });
      const made = await newNote(api, target, "Here it is.");
      const edge = (await api.brain.graph()).edges.find((e) => e.from === from.id);
      expect(edge).toMatchObject({ to: made.id, targetTitle: target, resolved: true });
      await api.brain.deleteNote(made.id);
      expect((await api.brain.graph()).edges.find((e) => e.from === from.id)).toMatchObject({ to: null, resolved: false });
    });

    it("records a source folder without consent, and changes, syncs and removes it", async () => {
      const api = await makeApi();
      const source = await api.brain.addSource(folder);
      cleanups.push(() => api.brain.removeSource(source.id));
      expect(source).toMatchObject({ path: folder, enabled: false, includeDocuments: false, noteCount: 0, lastSyncAt: null });
      expect(["idle", "syncing"]).toContain(source.status);
      expect((await api.brain.graph()).sources.some((row) => row.id === source.id)).toBe(true);
      const on = await api.brain.updateSource(source.id, { enabled: true });
      expect(on).toMatchObject({ id: source.id, enabled: true, includeDocuments: false });
      const docs = await api.brain.updateSource(source.id, { includeDocuments: true });
      expect(docs).toMatchObject({ enabled: true, includeDocuments: true });
      await api.brain.syncSource(source.id);
      await expect.poll(async () => (await sourceOf(api, source.id)).status, { timeout: 10_000 }).not.toBe("syncing");
      expect(["idle", "synced"]).toContain((await sourceOf(api, source.id)).status);
      await api.brain.removeSource(source.id);
      expect((await api.brain.graph()).sources.some((row) => row.id === source.id)).toBe(false);
      await expect(api.brain.removeSource(source.id)).rejects.toThrow();
      await expect(api.brain.syncSource(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.brain.updateSource(UNKNOWN_ID, { enabled: true })).rejects.toThrow();
    });

    it("refuses to sync a source that is off", async () => {
      const api = await makeApi();
      const source = await api.brain.addSource(folder);
      cleanups.push(() => api.brain.removeSource(source.id));
      await expect(api.brain.syncSource(source.id)).rejects.toMatchObject({ status: 409, code: "source_disabled" });
    });

    it("ends synced when a source is turned on, and forgets everything when it is turned off", async () => {
      const api = await makeApi();
      const source = await api.brain.addSource(folder);
      cleanups.push(() => api.brain.removeSource(source.id));
      await api.brain.updateSource(source.id, { enabled: true });
      await expect.poll(async () => (await sourceOf(api, source.id)).status, { timeout: 10_000 }).toBe("synced");
      expect((await sourceOf(api, source.id)).lastSyncAt).not.toBeNull();
      const off = await api.brain.updateSource(source.id, { enabled: false });
      expect(off).toMatchObject({ enabled: false, status: "idle", noteCount: 0, lastSyncAt: null, errorCode: null });
      expect(await sourceOf(api, source.id)).toMatchObject({ status: "idle", noteCount: 0, lastSyncAt: null, errorCode: null });
    });

    it("tells brain subscribers about notes", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("brain", (change) => changes.push(change));
      try {
        await streamOpens();
        const note = await newNote(api, uniqueWord("Watched"), "body");
        await api.brain.saveNote({ id: note.id, title: note.title, body: "body 2" });
        await api.brain.deleteNote(note.id);
        const seen = (type: string) => changes.some((c) => c.area === "brain" && c.type === type && c.id === note.id);
        await expect.poll(() => seen("created") && seen("updated") && seen("deleted"), { timeout: 5_000 }).toBe(true);
      } finally {
        stop();
      }
    });
  });
}
