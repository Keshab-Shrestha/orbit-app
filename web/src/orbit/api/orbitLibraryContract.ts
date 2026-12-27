// @effect-diagnostics nodeBuiltinImport:off - contract fixtures use synchronous Node filesystem and child-process APIs.
// The part of the OrbitApi contract for projects, skills, the hub and plugins (ADR-027). `defineOrbitContract` calls it, so
// the mock and the live client both run it. It must pass from any start state: it only looks at rows it made itself.
// The two clients differ on purpose in three places, and the contract asks `status()` instead of assuming:
// the live hub reads one GitHub repo that the owner names (it is empty until then), the live skills are read-only files, and the live service cannot start an MCP server.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import type { OrbitApi, OrbitChange } from "./orbitApi";

const STREAM_OPEN_MS = 300;
const streamOpens = () => new Promise((resolve) => setTimeout(resolve, STREAM_OPEN_MS));
const word = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

export function defineLibraryContract(label: string, makeApi: () => OrbitApi | Promise<OrbitApi>): void {
  describe(`Projects, skills, hub and plugins contract: ${label}`, () => {
    let root = "";
    beforeAll(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), "orbit-library-contract-")));
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => {
      for (const clean of cleanups.splice(0).reverse()) await clean().catch(() => undefined);
    });

    /** A new empty folder. A project needs its own, because the live service refuses a folder that a project already uses. */
    const folder = () => {
      const path = realpathSync(mkdtempSync(join(root, "p-")));
      return path;
    };
    async function newProject(api: OrbitApi, name = word("site")) {
      const project = await api.projects.create({ name, path: folder() });
      cleanups.push(() => api.projects.remove(project.id));
      return project;
    }

    // ---- projects ----

    it("makes a project, reads it back, renames it, archives it and removes it", async () => {
      const api = await makeApi();
      const name = word("cedar");
      const path = folder();
      const project = await api.projects.create({ name, path });
      expect(project).toMatchObject({ name, path });
      expect(Boolean(project.archived)).toBe(false);
      expect(await api.projects.get(project.id)).toMatchObject({ id: project.id, name, path });
      expect((await api.projects.list()).some((row) => row.id === project.id)).toBe(true);
      const renamed = await api.projects.update(project.id, { name: `${name} two` });
      expect(renamed.name).toBe(`${name} two`);
      const archived = await api.projects.update(project.id, { archived: true });
      expect(archived.archived).toBe(true);
      expect((await api.projects.get(project.id))?.archived).toBe(true);
      expect((await api.projects.update(project.id, { archived: false })).archived).toBe(false);
      await api.projects.remove(project.id);
      expect(await api.projects.get(project.id)).toBeNull();
      expect((await api.projects.list()).some((row) => row.id === project.id)).toBe(false);
    });

    it("keeps the source folders and the remote address of a project, and a later change keeps the other", async () => {
      const api = await makeApi();
      const project = await newProject(api);
      const withSources = await api.projects.update(project.id, { sources: ["~/Documents/notes", "/tmp/orbit-notes"] });
      expect(withSources.sources).toEqual(["~/Documents/notes", "/tmp/orbit-notes"]);
      const withRemote = await api.projects.update(project.id, { remoteUrl: "https://example.com/me/site.git" });
      expect(withRemote).toMatchObject({ remoteUrl: "https://example.com/me/site.git", sources: ["~/Documents/notes", "/tmp/orbit-notes"] });
      expect((await api.projects.get(project.id))?.sources).toEqual(["~/Documents/notes", "/tmp/orbit-notes"]);
      expect((await api.projects.update(project.id, { sources: [] })).sources).toEqual([]);
    });

    it("rejects a change to a project that does not exist, and a read of it gives null", async () => {
      const api = await makeApi();
      expect(await api.projects.get("no-such-project")).toBeNull();
      await expect(api.projects.update("no-such-project", { name: "x" })).rejects.toThrow();
    });

    it("tells subscribers about a project that is made and removed", async () => {
      const api = await makeApi();
      const changes: OrbitChange[] = [];
      const stop = api.subscribe("projects", (change) => changes.push(change));
      try {
        await streamOpens();
        const project = await api.projects.create({ name: word("watched"), path: folder() });
        await api.projects.remove(project.id);
        const seen = (type: string) => changes.some((c) => c.area === "projects" && c.type === type && c.id === project.id);
        await expect.poll(() => seen("created") && seen("deleted"), { timeout: 5_000 }).toBe(true);
      } finally {
        stop();
      }
    });

    // ---- skills ----

    it("lists skills with a name, a body and an owner, and a read of an unknown skill gives null", async () => {
      const api = await makeApi();
      const skills = await api.skills.list();
      expect(skills.length).toBeGreaterThan(0);
      for (const skill of skills) {
        expect(typeof skill.id).toBe("string");
        expect(typeof skill.name).toBe("string");
        expect(typeof skill.body).toBe("string");
        expect(Array.isArray(skill.agentIds)).toBe(true);
        expect(["own", "hub"]).toContain(skill.source);
      }
      const first = skills[0]!;
      expect(await api.skills.get(first.id)).toMatchObject({ id: first.id, name: first.name });
      expect(await api.skills.get("no-such-skill")).toBeNull();
    });

    it("writes a skill only when it says that it can", async () => {
      const api = await makeApi();
      const { available } = await api.skills.status();
      expect(typeof available).toBe("boolean");
      if (available) {
        const skill = await api.skills.create({ name: word("S"), description: "d", body: "# S" });
        expect((await api.skills.get(skill.id))?.name).toBe(skill.name);
        await api.skills.remove(skill.id);
        return;
      }
      const first = (await api.skills.list())[0]!;
      await expect(api.skills.create({ name: "x", description: "d", body: "b" })).rejects.toMatchObject({ code: "not_available" });
      await expect(api.skills.update(first.id, { body: "changed" })).rejects.toMatchObject({ code: "not_available" });
      await expect(api.skills.remove(first.id)).rejects.toMatchObject({ code: "not_available" });
      expect((await api.skills.get(first.id))?.body).toBe(first.body);
    });

    // ---- hub ----

    it("has a hub with a source, a list, a limit and a status", async () => {
      const api = await makeApi();
      const status = await api.hub.status();
      expect(typeof status.available).toBe("boolean");
      expect(await api.hub.source.get()).toBe(status.source ?? null);
      const limits = await api.hub.limits();
      expect(limits.max).toBeGreaterThan(0);
      const found = await api.hub.search("");
      // No source, no skills: the hub never invents a list.
      if ((status.source ?? null) === null) expect(found).toEqual([]);
      expect(limits.installed).toBe(found.filter((skill) => skill.installed).length);
    });

    // ---- plugins ----

    async function newPlugin(api: OrbitApi, source = "npx -y some-server --read-only") {
      const plugin = await api.plugins.create({ kind: "mcp", name: word("srv"), source });
      cleanups.push(() => api.plugins.remove(plugin.id));
      return plugin;
    }

    it("saves an MCP server off, untrusted, with no tools and no agents", async () => {
      const api = await makeApi();
      const plugin = await newPlugin(api);
      expect(plugin).toMatchObject({ kind: "mcp", enabled: false, trusted: false, status: "off", tools: [], agentIds: [] });
      expect(plugin.detail).toBeNull();
      expect(await api.plugins.get(plugin.id)).toEqual(plugin);
      expect((await api.plugins.list()).some((row) => row.id === plugin.id)).toBe(true);
    });

    it("turns a server on, trusts it, and tests it only when it can", async () => {
      const api = await makeApi();
      const { available } = await api.plugins.status();
      // A command that does not exist: a live test must never start a real server here.
      const plugin = await newPlugin(api, "/no/such/orbit-test-server");
      const on = await api.plugins.update(plugin.id, { enabled: true });
      expect(on.enabled).toBe(true);
      expect(["ready", "untested"]).toContain(on.status);
      expect(on.status === "ready" ? available : true).toBe(true);
      const trusted = await api.plugins.update(plugin.id, { trusted: true });
      expect(trusted).toMatchObject({ enabled: true, trusted: true });
      expect((await api.plugins.update(plugin.id, { enabled: false })).status).toBe("off");
      if (available) {
        await api.plugins.update(plugin.id, { enabled: true });
        expect(["ready", "failed"]).toContain((await api.plugins.test(plugin.id)).status);
      } else {
        await expect(api.plugins.test(plugin.id)).rejects.toMatchObject({ code: "not_available" });
      }
    });

    it("keeps the agents of a server and refuses a duplicate name", async () => {
      const api = await makeApi();
      const agent = await api.agents.create({ name: "Pip", role: "Tester" });
      cleanups.push(() => api.agents.remove(agent.id));
      const plugin = await newPlugin(api);
      expect((await api.plugins.update(plugin.id, { agentIds: [agent.id] })).agentIds).toEqual([agent.id]);
      expect((await api.plugins.get(plugin.id))?.agentIds).toEqual([agent.id]);
      expect((await api.plugins.update(plugin.id, { agentIds: [] })).agentIds).toEqual([]);
      await expect(api.plugins.create({ kind: "mcp", name: plugin.name, source: "cmd" })).rejects.toThrow();
    });

    it("removes a server, and a change to a removed server is rejected", async () => {
      const api = await makeApi();
      const plugin = await api.plugins.create({ kind: "mcp", name: word("gone"), source: "cmd" });
      await api.plugins.remove(plugin.id);
      expect(await api.plugins.get(plugin.id)).toBeNull();
      await expect(api.plugins.update(plugin.id, { enabled: true })).rejects.toThrow();
    });
  });
}
