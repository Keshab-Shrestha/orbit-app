// Builds the client the pages use. Inside Orbit.app every area is live: no area falls back to the mock (ADR-028).
// An area with no real source yet answers a status call that says so. The mock is for a plain browser tab.

import type { OrbitApi, OrbitArea } from "./orbitApi";
import type { LiveSlice } from "./liveApi";

/** The live client: every area from `live`, nothing from the mock. The compiler fails here if `OrbitApi` gets a new area. */
export function liveOrbitApi(live: LiveSlice): OrbitApi {
  return {
    agents: live.agents,
    tasks: live.tasks,
    helpers: live.helpers,
    memory: live.memory,
    brain: live.brain,
    workflows: live.workflows,
    routines: live.routines,
    projects: live.projects,
    skills: live.skills,
    hub: live.hub,
    plugins: live.plugins,
    apps: live.apps,
    agentProposals: live.agentProposals,
    improvements: live.improvements,
    preferences: live.preferences,
    backgrounds: live.backgrounds,
    replies: live.replies,
    localBackup: live.localBackup,
    dashboard: live.dashboard,
    computer: live.computer,
    workspace: live.workspace,
    subscribe: live.subscribe,
  };
}

/**
 * Chooses later. Each call waits for `choice`: the live slice, or `null` for the mock.
 * Used when the page does not know yet if it runs inside Orbit.app.
 */
export function deferOrbitApi(mock: OrbitApi, choice: Promise<LiveSlice | null>): OrbitApi {
  const pick = async () => (await choice) ?? mock;
  const crud = <K extends "agents" | "tasks" | "workflows" | "routines" | "projects" | "skills" | "plugins">(name: K): OrbitApi[K] =>
    ({
      list: async () => (await pick())[name].list(),
      get: async (id: string) => (await pick())[name].get(id),
      create: async (input: never) => (await pick())[name].create(input),
      update: async (id: string, patch: never) => (await pick())[name].update(id, patch),
      remove: async (id: string) => (await pick())[name].remove(id),
    }) as unknown as OrbitApi[K];
  const helpers: OrbitApi["helpers"] = {
    soulVersions: async (id) => (await pick()).helpers.soulVersions(id),
    saveSoul: async (id, input) => (await pick()).helpers.saveSoul(id, input),
    setPaused: async (id, paused) => (await pick()).helpers.setPaused(id, paused),
    setReportsTo: async (id, manager) => (await pick()).helpers.setReportsTo(id, manager),
    usage: async (id) => (await pick()).helpers.usage(id),
    taskDetail: async (id) => (await pick()).helpers.taskDetail(id),
    moveTask: async (id, to) => (await pick()).helpers.moveTask(id, to),
    moveTaskFromRun: async (id, lane, runStartedAtMs) => (await pick()).helpers.moveTaskFromRun(id, lane, runStartedAtMs),
    addNote: async (id, text) => (await pick()).helpers.addNote(id, text),
    undoCheckpoint: async (id, checkpoint) => (await pick()).helpers.undoCheckpoint(id, checkpoint),
  };
  const memory: OrbitApi["memory"] = {
    list: async () => (await pick()).memory.list(),
    add: async (input) => (await pick()).memory.add(input),
    edit: async (id, text) => (await pick()).memory.edit(id, text),
    forget: async (id) => (await pick()).memory.forget(id),
    clear: async (kind) => (await pick()).memory.clear(kind),
    keepChat: async (title) => (await pick()).memory.keepChat(title),
    status: async () => (await pick()).memory.status(),
    suggestions: {
      list: async () => (await pick()).memory.suggestions.list(),
      accept: async (id) => (await pick()).memory.suggestions.accept(id),
      propose: async (input) => (await pick()).memory.suggestions.propose(input),
      deny: async (id) => (await pick()).memory.suggestions.deny(id),
      undo: async (id) => (await pick()).memory.suggestions.undo(id),
    },
  };
  const brain: OrbitApi["brain"] = {
    graph: async () => (await pick()).brain.graph(),
    importChunks: async chunks => {
      const brain = (await pick()).brain;
      if (brain.importChunks) return brain.importChunks(chunks);
      const known = new Set((await brain.graph()).nodes.map(node => node.body));
      let saved = 0;
      for (const chunk of chunks) {
        if (known.has(chunk.body)) continue;
        await brain.saveNote(chunk);
        known.add(chunk.body);
        saved++;
      }
      return { saved };
    },
    saveNote: async (note) => (await pick()).brain.saveNote(note),
    deleteNote: async (id) => (await pick()).brain.deleteNote(id),
    search: async (query) => (await pick()).brain.search(query),
    rag: async (input) => (await pick()).brain.rag(input),
    ragEmbed: async (items) => (await pick()).brain.ragEmbed(items),
    ragUnembedded: async (limit) => (await pick()).brain.ragUnembedded(limit),
    screenMemory: async () => (await pick()).brain.screenMemory(),
    forgetScreenMemory: async (appKey) => (await pick()).brain.forgetScreenMemory(appKey),
    addSource: async (path) => (await pick()).brain.addSource(path),
    removeSource: async (id) => (await pick()).brain.removeSource(id),
    syncSource: async (id) => (await pick()).brain.syncSource(id),
    updateSource: async (id, patch) => (await pick()).brain.updateSource(id, patch),
  };
  const workflows: OrbitApi["workflows"] = {
    ...crud("workflows"),
    run: async (id, onProgress) => (await pick()).workflows.run(id, onProgress),
    setEnabled: async (id, enabled) => (await pick()).workflows.setEnabled(id, enabled),
    duplicate: async (id) => (await pick()).workflows.duplicate(id),
    cancelSteps: async (...args) => {
      const cancel = (await pick()).workflows.cancelSteps;
      if(!cancel) throw new Error("Workflow cancellation unavailable.");
      return cancel(...args);
    },
    controlExecution: async (...args) => {
      const control = (await pick()).workflows.controlExecution;
      if (!control) throw new Error("Workflow controls unavailable.");
      return control(...args);
    },
    history: async (id) => (await pick()).workflows.history(id),
    runner: async () => (await pick()).workflows.runner(),
  };
  const routines: OrbitApi["routines"] = {
    ...crud("routines"),
    pause: async (id, paused) => (await pick()).routines.pause(id, paused),
  };
  const skills: OrbitApi["skills"] = {
    ...crud("skills"),
    status: async () => (await pick()).skills.status(),
    versions: async (id) => (await pick()).skills.versions(id),
    compareVersion: async (id, version) => (await pick()).skills.compareVersion(id, version),
    restoreVersion: async (id, version, currentToken) => (await pick()).skills.restoreVersion(id, version, currentToken),
  };
  const hub: OrbitApi["hub"] = {
    status: async () => (await pick()).hub.status(),
    search: async (query) => (await pick()).hub.search(query),
    limits: async () => (await pick()).hub.limits(),
    revision: async (id,restore,expected)=>{
      const hub=(await pick()).hub;
      if(!hub.revision)throw Error("Review unavailable.");
      return hub.revision(id,restore,expected);
    },
    install: async (id) => (await pick()).hub.install(id),
    reject: async (id) => (await pick()).hub.reject(id),
    uninstall: async (id, options) => (await pick()).hub.uninstall(id, options),
    update: async (id) => (await pick()).hub.update(id),
    source: {
      get: async () => (await pick()).hub.source.get(),
      set: async (repo) => (await pick()).hub.source.set(repo),
    },
  };
  const plugins: OrbitApi["plugins"] = {
    ...crud("plugins"),
    pinVersion: async (id, source, version) => {
      const api = (await pick()).plugins;
      if (!api.pinVersion) throw new Error("Version changes unavailable.");
      return api.pinVersion(id, source, version);
    },
    test: async (id) => (await pick()).plugins.test(id),
    status: async () => (await pick()).plugins.status(),
    stopTest: async (id, token) => {
      const api = (await pick()).plugins;
      if (!api.stopTest) throw new Error("Connection test controls unavailable.");
      return api.stopTest(id, token);
    },
  };
  const agentProposals: OrbitApi["agentProposals"] = {
    list: async () => (await pick()).agentProposals.list(),
    approve: async (id) => (await pick()).agentProposals.approve(id),
    reject: async (id) => (await pick()).agentProposals.reject(id),
  };
  const improvements: OrbitApi["improvements"] = {
    skillChanges: {
      list: async () => (await pick()).improvements.skillChanges.list(),
      propose: async (input) => (await pick()).improvements.skillChanges.propose(input),
      suggest: async () => (await pick()).improvements.skillChanges.suggest(),
      review: async (id) => (await pick()).improvements.skillChanges.review(id),
      approve: async (id, token) => (await pick()).improvements.skillChanges.approve(id, token),
      reject: async (id) => (await pick()).improvements.skillChanges.reject(id),
      restore: async (id, merge) => (await pick()).improvements.skillChanges.restore(id,merge),
    },
    list: async (state) => (await pick()).improvements.list(state),
    approve: async (id) => (await pick()).improvements.approve(id),
    propose: async (input) => (await pick()).improvements.propose(input),
    reject: async (id) => (await pick()).improvements.reject(id),
    revert: async (id) => (await pick()).improvements.revert(id),
  };
  const preferences: OrbitApi["preferences"] = {
    get: async () => (await pick()).preferences.get(),
    put: async (values) => (await pick()).preferences.put(values),
  };
  const backgrounds: OrbitApi["backgrounds"] = {
    list: async () => (await pick()).backgrounds.list(),
    add: async (file, name) => (await pick()).backgrounds.add(file, name),
    remove: async (name) => (await pick()).backgrounds.remove(name),
  };
  const apps: OrbitApi["apps"] = {
    list: async () => (await pick()).apps.list(),
    page: async (id) => (await pick()).apps.page(id),
    versions: async (id) => (await pick()).apps.versions(id),
    version: async (id, n) => (await pick()).apps.version(id, n),
    restore: async (id, n) => (await pick()).apps.restore(id, n),
    remove: async (id) => (await pick()).apps.remove(id),
    notes: {
      get: async (id, key) => (await pick()).apps.notes.get(id, key),
      set: async (id, key, value) => (await pick()).apps.notes.set(id, key, value),
      remove: async (id, key) => (await pick()).apps.notes.remove(id, key),
      keys: async (id) => (await pick()).apps.notes.keys(id),
    },
    proposals: {
      list: async () => (await pick()).apps.proposals.list(),
      get: async (id) => (await pick()).apps.proposals.get(id),
      approve: async (id) => (await pick()).apps.proposals.approve(id),
      reject: async (id) => (await pick()).apps.proposals.reject(id),
    },
  };
  const replies: OrbitApi["replies"] = {
    status: async () => (await pick()).replies.status(),
    list: async () => (await pick()).replies.list(),
    draft: async (input) => (await pick()).replies.draft(input),
    edit: async (id, text) => (await pick()).replies.edit(id, text),
    regenerate: async (id, tone) => (await pick()).replies.regenerate(id, tone),
    insert: async (id) => (await pick()).replies.insert(id),
    dismiss: async (id) => (await pick()).replies.dismiss(id),
    clear: async (scope) => (await pick()).replies.clear(scope),
  };
  const localBackup: OrbitApi["localBackup"] = {
    status: async () => (await pick()).localBackup.status(),
    get: async () => (await pick()).localBackup.get(),
    save: async (input) => (await pick()).localBackup.save(input),
    check: async () => (await pick()).localBackup.check(),
    send: async (text) => (await pick()).localBackup.send(text),
    clear: async () => (await pick()).localBackup.clear(),
  };
  const dashboard: OrbitApi["dashboard"] = {
    status: async () => (await pick()).dashboard.status(),
    stats: async () => (await pick()).dashboard.stats(),
    usageStatus: async () => (await pick()).dashboard.usageStatus(),
    usageSummary: async (range) => (await pick()).dashboard.usageSummary(range),
    needsYou: async () => (await pick()).dashboard.needsYou(),
    brief: async () => (await pick()).dashboard.brief(),
    notices: async () => (await pick()).dashboard.notices(),
    dismissNotice: async (id) => (await pick()).dashboard.dismissNotice(id),
    git: async () => (await pick()).dashboard.git(),
  };
  const computer: OrbitApi["computer"] = {
    status: async () => (await pick()).computer.status(),
    requestPermissions: async () => (await pick()).computer.requestPermissions(),
    settings: async () => (await pick()).computer.settings(),
    updateSettings: async (patch) => (await pick()).computer.updateSettings(patch),
    audit: async () => (await pick()).computer.audit(),
  };
  const workspace: OrbitApi["workspace"] = {
    status: async () => (await pick()).workspace.status(),
    get: async (projectId) => (await pick()).workspace.get(projectId),
    commit: async (projectId, message) => (await pick()).workspace.commit(projectId, message),
  };
  return {
    agents: crud("agents"),
    tasks: crud("tasks"),
    helpers,
    memory,
    brain,
    workflows,
    routines,
    projects: crud("projects"),
    skills,
    hub,
    plugins,
    apps,
    agentProposals,
    improvements,
    preferences,
    backgrounds,
    replies,
    localBackup,
    dashboard,
    computer,
    workspace,
    subscribe(area: OrbitArea, listener) {
      let stop: () => void = () => {};
      let cancelled = false;
      void choice.then((live) => {
        if (cancelled) return;
        stop = live ? live.subscribe(area, listener) : mock.subscribe(area, listener);
      });
      return () => {
        cancelled = true;
        stop();
      };
    },
  };
}
