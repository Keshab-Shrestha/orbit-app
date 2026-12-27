// The mock of the memory, skills, hub and plugins areas. Same rules as `mockCollection.ts`:
// rows are replaced, never mutated, and every change emits on the bus.
import type { HubApi, MemoryApi, MemoryStatus, MemorySuggestion, PluginsApi, SkillsApi, SkillText, SkillVersion } from "./knowledgeTypes";
import type { MockBus } from "./mockBus";
import { orbitNotFound, createMockCollection, crudFor, type MockCollection } from "./mockCollection";
import type { HubSkill, MemoryFact, NewPlugin, NewSkill, Plugin, Skill } from "./types";

export const HUB_INSTALL_LIMIT = 30;
/** The repo that the mock hub starts with, so the page shows its fixtures. */
const HUB_MOCK_SOURCE = "orbit-community/skills";
const MAX_FACT_LENGTH = 2000;

type SuggestionState = "open" | "accepted" | "denied";
interface SuggestionRow {
  readonly suggestion: MemorySuggestion;
  readonly state: SuggestionState;
  /** The fact an accepted suggestion made. */
  readonly factId: string | null;
}

function cleanText(text: string): string {
  const clean = text.trim();
  if (clean === "") throw new Error("Orbit: the text is empty.");
  if (clean.length > MAX_FACT_LENGTH) {
    throw new Error(`Orbit: the text is longer than ${MAX_FACT_LENGTH} characters.`);
  }
  return clean;
}

export function createMemoryMock(
  facts: MockCollection<MemoryFact>,
  suggestionSeed: ReadonlyArray<MemorySuggestion>,
  statusSeed: MemoryStatus,
  bus: MockBus,
  now: () => string,
): MemoryApi {
  let rows: ReadonlyArray<SuggestionRow> = suggestionSeed.map((suggestion) => ({
    suggestion,
    state: "open",
    factId: null,
  }));
  let status = statusSeed;
  const setRow = (id: string, next: (row: SuggestionRow) => SuggestionRow): SuggestionRow => {
    const row = rows.find((candidate) => candidate.suggestion.id === id);
    if (!row) throw orbitNotFound("memory", id);
    const updated = next(row);
    rows = rows.map((candidate) => (candidate === row ? updated : candidate));
    bus.emit({ area: "memory", type: "updated", id });
    return updated;
  };
  const add = (kind: MemoryFact["kind"], text: string, source: string, sourceRef?: MemoryFact["sourceRef"]) =>
    facts.add({ id: facts.newId(), kind, text: cleanText(text), source, sourceRef, createdAt: now() });

  return {
    list: async () => facts.rows(),
    add: async (input) => add(input.kind ?? "fact", input.text, input.source ?? "you told me"),
    edit: async (id, text) => facts.replace(id, (fact) => ({ ...fact, text: cleanText(text) })),
    forget: async (id) => facts.drop(id),
    async clear(kind) {
      for (const fact of facts.rows().filter((row) => kind === undefined || row.kind === kind)) {
        facts.drop(fact.id);
      }
    },
    async keepChat(chatTitle) {
      const title = chatTitle.trim() || "Untitled chat";
      status = { ...status, keptChats: status.keptChats + 1, lastIndexedAt: now() };
      return add("episode", `Kept this chat in memory: ${title}.`, `Chat: ${title}`);
    },
    status: async () => status,
    suggestions: {
      list: async () => rows.filter((row) => row.state === "open").map((row) => row.suggestion),
      async propose({ text, sourceRef }) {
        const suggestion = { id: facts.newId(), text: cleanText(text), source: "From a chat", sourceRef, createdAt: now() };
        rows = [{ suggestion, state: "open", factId: null }, ...rows];
        bus.emit({ area: "memory", type: "created", id: suggestion.id });
        return suggestion;
      },
      async accept(id) {
        const open = setRow(id, (row) => {
          if (row.state !== "open") throw new Error(`Orbit: suggestion "${id}" is already decided.`);
          return row;
        });
        const fact = add("fact", open.suggestion.text, open.suggestion.source, open.suggestion.sourceRef);
        setRow(id, (row) => ({ ...row, state: "accepted", factId: fact.id }));
        return fact;
      },
      async deny(id) {
        setRow(id, (row) => ({ ...row, state: "denied" }));
      },
      async undo(id) {
        const row = setRow(id, (current) => ({ ...current, state: "open" }));
        const factId = row.factId;
        setRow(id, (current) => ({ ...current, factId: null }));
        if (factId !== null && facts.rows().some((fact) => fact.id === factId)) facts.drop(factId);
      },
    },
  };
}

function bumpMinor(version: string): string {
  const [major = "0", minor = "0"] = version.split(".");
  return `${major}.${Number(minor) + 1}.0`;
}

export function createHubMock(
  skills: MockCollection<HubSkill>,
  limit: number = HUB_INSTALL_LIMIT,
): HubApi {
  let source: string | null = HUB_MOCK_SOURCE;
  const installedCount = () => skills.rows().filter((skill) => skill.installed).length;
  const row = (id: string) => {
    const found = skills.rows().find((skill) => skill.id === id);
    if (!found) throw orbitNotFound("hub", id);
    return found;
  };
  return {
    status: async () => ({ available: true, source }),
    source: {
      get: async () => source,
      set: async (repo) => {
        source = repo.trim();
        return source;
      },
    },
    async search(query) {
      const needle = query.trim().toLowerCase();
      return skills
        .rows()
        .filter((skill) =>
          [skill.name, skill.description, skill.author].some((text) =>
            text.toLowerCase().includes(needle),
          ),
        );
    },
    limits: async () => ({ installed: installedCount(), max: limit }),
    async install(id) {
      if (!row(id).installed && installedCount() >= limit) {
        throw new Error(`Orbit: the hub allows ${limit} skills. Uninstall one first.`);
      }
      return skills.replace(id, (skill) => ({
        ...skill,
        installed: true,
        pending: false,
        updateAvailable: false,
      }));
    },
    reject: async (id) => skills.replace(id, (skill) => ({ ...skill, pending: false })),
    async uninstall(id, options) {
      const skill = row(id);
      if (!skill.installed) throw new Error(`Orbit: hub skill "${id}" is not installed.`);
      if (skill.handEdited && options?.force !== true) {
        throw new Error(`Orbit: "${skill.name}" was edited by hand. Uninstall with force to delete the changes.`);
      }
      return skills.replace(id, (current) => ({
        ...current,
        installed: false,
        updateAvailable: false,
        handEdited: false,
      }));
    },
    async update(id) {
      if (!row(id).updateAvailable) throw new Error(`Orbit: hub skill "${id}" has no update.`);
      return skills.replace(id, (skill) => ({
        ...skill,
        updateAvailable: false,
        handEdited: false,
        version: bumpMinor(skill.version),
      }));
    },
  };
}

/** Own skills. A save that changes the body keeps the old body as the backup. */
export function createSkillsMock(skills: MockCollection<Skill>): SkillsApi {
  const crud = crudFor<Skill, NewSkill>(skills, (input, id) => ({
    id,
    name: input.name,
    description: input.description,
    body: input.body,
    sourceRef: input.sourceRef,
    agentIds: [],
    source: "own",
    backup: null,
  }));
  const history = new Map<string, Array<SkillVersion & { text: SkillText }>>();
  const text = ({ name, description, body }: Skill): SkillText => ({ name, description, body });
  const versions = (skill: Skill): ReadonlyArray<SkillVersion & { text: SkillText }> => {
    const saved = history.get(skill.id);
    return saved ?? (skill.backup === null ? [] : [{ id: "legacy", supersededAt: null, text: { ...text(skill), body: skill.backup } }]);
  };
  const update: SkillsApi["update"] = async (id, patch) => skills.replace(id, (skill) => {
    const next = { ...skill, ...patch, id: skill.id };
    if (JSON.stringify(text(skill)) !== JSON.stringify(text(next))) {
      const previous = versions(skill);
      const version = (Number(previous[0]?.id) || 0) + 1;
      history.set(id, [{ id: String(version), supersededAt: Date.now(), text: text(skill) }, ...previous]);
    }
    return { ...next, backup: next.body !== skill.body ? skill.body : skill.backup };
  });
  const find = async (id: string) => {
    const skill = await crud.get(id);
    if (!skill) throw orbitNotFound("skills", id);
    return skill;
  };
  const compareVersion: SkillsApi["compareVersion"] = async (id, version) => {
    const skill = await find(id);
    const entries = versions(skill);
    const match = entries.find((entry) => entry.id === version);
    if (!match) throw orbitNotFound("skills", version);
    const current = text(skill);
    return { current, previous: match.id === "legacy" ? { ...current, body: match.text.body } : match.text,
      currentToken: JSON.stringify([current, entries[0]?.id]) };
  };
  return {
    ...crud,
    status: async () => ({ available: true }),
    update,
    remove: async (id) => { await crud.remove(id); history.delete(id); },
    versions: async (id) => versions(await find(id)).map(({ id, supersededAt }) => ({ id, supersededAt })),
    compareVersion,
    restoreVersion: async (id, version, currentToken) => {
      const comparison = await compareVersion(id, version);
      if (comparison.currentToken !== currentToken) throw new Error("The skill changed. Compare the versions again.");
      if ((await find(id)).archived) throw new Error("Reactivate the skill before restoring an earlier version.");
      await update(id, comparison.previous);
    },
  };
}

/** Plugins. A server that is "failed" in the seed keeps failing its test (the mock has no process). */
export function createPluginsMock(seed: ReadonlyArray<Plugin>, bus: MockBus): PluginsApi {
  const plugins = createMockCollection("plugins", seed, bus);
  const failing = new Set(seed.filter((plugin) => plugin.status === "failed").map((plugin) => plugin.id));
  const crud = crudFor(plugins, (input: NewPlugin, id): Plugin => {
    if (plugins.rows().some((plugin) => plugin.name === input.name)) {
      throw new Error(`Orbit: a plugin named "${input.name}" exists.`);
    }
    return {
      id,
      kind: input.kind,
      name: input.name,
      source: input.source,
      enabled: false,
      trusted: false,
      status: "off",
      detail: null,
      tools: [],
      agentIds: [],
    };
  });
  const statusFor = (plugin: Plugin): Plugin["status"] =>
    !plugin.enabled ? "off" : failing.has(plugin.id) ? "failed" : "ready";
  return {
    ...crud,
    status: async () => ({ available: true }),
    update: async (id, patch) =>
      plugins.replace(id, (plugin) => {
        const next = { ...plugin, ...patch, id: plugin.id };
        return patch.enabled === undefined ? next : { ...next, status: statusFor(next) };
      }),
    async test(id) {
      const found = plugins.rows().find((plugin) => plugin.id === id);
      if (!found) throw orbitNotFound("plugins", id);
      if (!found.enabled) {
        return plugins.replace(id, (plugin) => ({ ...plugin, status: "off", detail: "Turned off" }));
      }
      if (failing.has(id)) {
        return plugins.replace(id, (plugin) => ({
          ...plugin,
          status: "failed",
          detail: plugin.detail ?? "Could not start: exit code 1.",
        }));
      }
      return plugins.replace(id, (plugin) => {
        const tools = plugin.tools.length > 0 ? plugin.tools : [`${plugin.name}_list`, `${plugin.name}_get`];
        return { ...plugin, status: "ready", detail: `${tools.length} tools found`, tools };
      });
    },
  };
}
