// The part of the OrbitApi contract for workflows and routines (ADR-026). `defineOrbitContract` calls it, so the
// mock and the live client both run it. It must pass from any start state: it only looks at rows it made itself.

import { afterEach, describe, expect, it } from "vite-plus/test";

import type { OrbitApi } from "./orbitApi";

const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";

export interface AutomationsContractOptions {
  /** What `api.workflows.runner()` must say: the mock simulates runs (true), the live service has no runner (false). */
  readonly runnerAvailable: boolean;
}

const word = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 8)}`;

export function defineAutomationsContract(
  label: string,
  makeApi: () => OrbitApi | Promise<OrbitApi>,
  options: AutomationsContractOptions,
): void {
  describe(`Automations contract: ${label}`, () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => {
      for (const clean of cleanups.splice(0).reverse()) await clean().catch(() => undefined);
    });

    async function newAgent(api: OrbitApi, name = "Pip") {
      const agent = await api.agents.create({ name, role: "Tester" });
      cleanups.push(() => api.agents.remove(agent.id));
      return agent;
    }
    async function newWorkflow(api: OrbitApi, input: Parameters<OrbitApi["workflows"]["create"]>[0] = { name: word("Flow"), trigger: { kind: "manual" } }) {
      const workflow = await api.workflows.create(input);
      cleanups.push(() => api.workflows.remove(workflow.id));
      return workflow;
    }
    const step = (id: string, agentId: string, prompt = "Do the thing") => ({ id, agentId, prompt });

    it("creates a workflow with the documented defaults and reads it back", async () => {
      const api = await makeApi();
      const name = word("Brief");
      const workflow = await newWorkflow(api, { name, trigger: { kind: "schedule", every: "Every weekday at 08:30" } });
      expect(workflow).toMatchObject({
        name,
        enabled: true,
        trigger: { kind: "schedule", every: "Every weekday at 08:30" },
        steps: [],
        layout: { trigger: { x: 0, y: 0 } },
        lastRunAt: null,
      });
      expect(await api.workflows.get(workflow.id)).toEqual(workflow);
      expect((await api.workflows.list()).some((row) => row.id === workflow.id)).toBe(true);
      expect(await api.workflows.get(UNKNOWN_ID)).toBeNull();
    });

    // ADR-114: steps wait for the steps they name. No list means the step before it. An empty list means start at once.
    it("keeps the dependencies of steps and refuses a circle, an unknown step and a step that waits for itself", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const workflow = await newWorkflow(api);
      const dependsOn = (list: string[]) => ({ dependsOn: list });
      const saved = await api.workflows.update(workflow.id, {
        steps: [step("a", agent.id), { ...step("b", agent.id), ...dependsOn([]) }, { ...step("c", agent.id), ...dependsOn(["a", "b"]) }],
      });
      expect(saved.steps.map((entry) => entry.dependsOn)).toEqual([undefined, [], ["a", "b"]]);
      expect((await api.workflows.get(workflow.id))?.steps.map((entry) => entry.dependsOn)).toEqual([undefined, [], ["a", "b"]]);
      const bad = [
        [{ ...step("a", agent.id), ...dependsOn(["a"]) }],
        [{ ...step("a", agent.id), ...dependsOn(["nope"]) }],
        [{ ...step("a", agent.id), ...dependsOn(["b"]) }, { ...step("b", agent.id), ...dependsOn(["a"]) }],
      ];
      for (const steps of bad) await expect(api.workflows.update(workflow.id, { steps })).rejects.toThrow();
      expect((await api.workflows.get(workflow.id))?.steps).toHaveLength(3);
    });

    it("keeps the schedule text exactly as the picker wrote it", async () => {
      const api = await makeApi();
      const workflow = await newWorkflow(api);
      for (const every of ["Every 15 minutes", "Every Mon, Wed at 08:00 (Asia/Tokyo)", "Once on 2026-12-01 at 09:00", "*/5 9-17 * * 1-5"]) {
        const saved = await api.workflows.update(workflow.id, { trigger: { kind: "schedule", every } });
        expect(saved.trigger).toEqual({ kind: "schedule", every });
        expect((await api.workflows.get(workflow.id))?.trigger).toEqual({ kind: "schedule", every });
      }
      const event = await api.workflows.update(workflow.id, { trigger: { kind: "event", name: "site.issue.opened" } });
      expect(event.trigger).toEqual({ kind: "event", name: "site.issue.opened" });
    });

    it("saves steps, and the canvas position of each node, and reads them back", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const workflow = await newWorkflow(api);
      const steps = [step("s1", agent.id, "Find items"), step("s2", agent.id)];
      const layout = { trigger: { x: 0, y: 0 }, s1: { x: 296, y: 32 }, s2: { x: 592, y: 0 } };
      const saved = await api.workflows.update(workflow.id, { steps, layout });
      expect(saved.steps).toEqual(steps);
      expect(saved.layout).toEqual(layout);
      // The canvas saves a whole layout with one node moved.
      const moved = await api.workflows.update(workflow.id, { layout: { ...layout, s1: { x: 310.5, y: -20 } } });
      expect(moved.layout.s1).toEqual({ x: 310.5, y: -20 });
      expect(moved.steps).toEqual(steps);
      expect((await api.workflows.get(workflow.id))?.layout).toEqual(moved.layout);
      // A step with no agent yet is a draft: it keeps the empty id.
      const draft = await api.workflows.update(workflow.id, { steps: [step("s1", "", "")] });
      expect(draft.steps).toEqual([step("s1", "", "")]);
    });

    it("refuses a ninth step", async () => {
      const api = await makeApi();
      const workflow = await newWorkflow(api);
      const nine = Array.from({ length: 9 }, (_, n) => step(`s${n + 1}`, ""));
      await expect(api.workflows.update(workflow.id, { steps: nine })).rejects.toThrow();
      expect((await api.workflows.get(workflow.id))?.steps).toEqual([]);
      const eight = await api.workflows.update(workflow.id, { steps: nine.slice(0, 8) });
      expect(eight.steps).toHaveLength(8);
    });

    it("turns a workflow on and off, copies it as an off copy with no history, and deletes it", async () => {
      const api = await makeApi();
      const agent = await newAgent(api);
      const workflow = await newWorkflow(api, {
        name: "Original",
        trigger: { kind: "manual" },
        steps: [step("s1", agent.id)],
        layout: { trigger: { x: 0, y: 0 }, s1: { x: 296, y: 32 } },
      });
      expect((await api.workflows.setEnabled(workflow.id, false)).enabled).toBe(false);
      expect((await api.workflows.setEnabled(workflow.id, true)).enabled).toBe(true);
      const copy = await api.workflows.duplicate(workflow.id);
      cleanups.push(() => api.workflows.remove(copy.id));
      expect(copy).toMatchObject({ name: "Original copy", enabled: false, lastRunAt: null, steps: workflow.steps, layout: workflow.layout, trigger: workflow.trigger });
      expect(copy.id).not.toBe(workflow.id);
      expect(await api.workflows.history(copy.id)).toEqual([]);
      await api.workflows.remove(workflow.id);
      expect(await api.workflows.get(workflow.id)).toBeNull();
      await expect(api.workflows.remove(workflow.id)).rejects.toThrow();
      await expect(api.workflows.update(UNKNOWN_ID, { name: "x" })).rejects.toThrow();
      await expect(api.workflows.duplicate(UNKNOWN_ID)).rejects.toThrow();
      await expect(api.workflows.history(UNKNOWN_ID)).rejects.toThrow();
    });

    it("keeps a workflow when its agent is deleted and clears the link", async () => {
      const api = await makeApi();
      const agent = await api.agents.create({ name: "Short lived", role: "Tester" });
      const workflow = await newWorkflow(api, { name: "Linked", trigger: { kind: "manual" }, steps: [step("s1", agent.id)] });
      await api.agents.remove(agent.id);
      const after = await api.workflows.get(workflow.id);
      expect(after?.steps).toHaveLength(1);
      expect(after?.steps[0]?.agentId).toBe("");
    });

    it("says whether anything can start an automation", async () => {
      const api = await makeApi();
      expect(await api.workflows.runner()).toEqual({ available: options.runnerAvailable });
    });

    it("tells workflow subscribers about every change", async () => {
      const api = await makeApi();
      const seen: Array<{ type: string; id?: string | undefined }> = [];
      const stop = api.subscribe("workflows", (change) => seen.push({ type: change.type, id: change.id }));
      try {
        await new Promise((resolve) => setTimeout(resolve, 300));
        const workflow = await newWorkflow(api);
        await api.workflows.update(workflow.id, { name: word("Renamed") });
        await api.workflows.remove(workflow.id);
        const has = (type: string) => seen.some((change) => change.type === type && change.id === workflow.id);
        await expect.poll(() => has("created") && has("updated") && has("deleted"), { timeout: 5_000 }).toBe(true);
      } finally {
        stop();
      }
    });

    it("round-trips a routine, pauses it, clears its agent and deletes it", async () => {
      const api = await makeApi();
      const agent = await newAgent(api, "Moss");
      const name = word("Inbox");
      const routine = await api.routines.create({ name, schedule: "Every weekday at 08:30", prompt: "Read mail", agentId: agent.id });
      cleanups.push(() => api.routines.remove(routine.id));
      expect(routine).toMatchObject({ name, schedule: "Every weekday at 08:30", agentId: agent.id, prompt: "Read mail", paused: false, lastRunAt: null, lastResult: null, nextRunAt: null });
      expect(await api.routines.get(routine.id)).toEqual(routine);
      expect((await api.routines.pause(routine.id, true)).paused).toBe(true);
      expect((await api.routines.pause(routine.id, false)).paused).toBe(false);
      expect((await api.routines.update(routine.id, { agentId: null })).agentId).toBeNull();
      expect((await api.routines.list()).some((row) => row.id === routine.id)).toBe(true);
      await api.routines.remove(routine.id);
      expect(await api.routines.get(routine.id)).toBeNull();
      await expect(api.routines.pause(UNKNOWN_ID, true)).rejects.toThrow();
      await expect(api.routines.remove(UNKNOWN_ID)).rejects.toThrow();
    });
  });
}
