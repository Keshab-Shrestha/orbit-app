import type { Agent, AgentTier, NewAgent } from "../api";
import type { NewAgentValues } from "./NewAgentDialog";

/** Limits of the store (`core/orbit-store/src/validate.rs`). Keep in step with it. */
export const MODEL_MAX = 100;
export const GRANTS_MAX = 50;
export const GRANT_MAX = 1024;
export const DEPARTMENT_MAX = 40;
export const SOUL_MAX = 20000;
/** The run limit of one agent: whole number, default 3. */
export const MIN_RUNS = 1;
export const MAX_RUNS = 10;
export const DEFAULT_MAX_RUNS = 3;

export interface AgentForm {
  readonly tier: AgentTier;
  /** Empty means: no department. */
  readonly department: string;
  /** The text of the number field. */
  readonly maxRuns: string;
  /** Empty means: use the project's default model. */
  readonly model: string;
  readonly browser: boolean;
  readonly folders: ReadonlyArray<string>;
  readonly skillIds: ReadonlyArray<string>;
}

export interface AgentFormErrors {
  readonly model?: string;
  readonly department?: string;
  readonly maxRuns?: string;
  readonly folders?: string;
}

export type AgentFormPatch = Partial<Pick<Agent, "model" | "browser" | "tier" | "department" | "maxRuns">> & {
  readonly folderGrants?: ReadonlyArray<string>;
  readonly skillIds?: ReadonlyArray<string>;
};

export function formFromAgent(agent: Agent): AgentForm {
  return {
    tier: agent.tier,
    department: agent.department ?? "",
    maxRuns: String(agent.maxRuns),
    model: agent.model ?? "",
    browser: agent.browser,
    folders: agent.folderGrants,
    skillIds: agent.skillIds,
  };
}

// eslint-disable-next-line no-control-regex -- the store refuses control characters.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;

/** The store trims a one-line text, then checks the length and control characters. */
function lineError(value: string, max: number): string | null {
  if (CONTROL.test(value.trim())) return "Use plain text on one line.";
  if (Array.from(value.trim()).length > max) return `Use at most ${max} characters.`;
  return null;
}

/** Adds a folder. Returns the same list for an empty or repeated entry. */
export function addFolder(folders: ReadonlyArray<string>, entry: string): ReadonlyArray<string> {
  const folder = entry.trim();
  return folder === "" || folders.includes(folder) ? folders : [...folders, folder];
}

export function validateAgentForm(form: AgentForm): AgentFormErrors {
  const model = form.model.trim() === "" ? null : lineError(form.model, MODEL_MAX);
  const department = form.department.trim() === "" ? null : lineError(form.department, DEPARTMENT_MAX);
  const runs = Number(form.maxRuns.trim());
  const maxRuns =
    form.maxRuns.trim() !== "" && Number.isInteger(runs) && runs >= MIN_RUNS && runs <= MAX_RUNS
      ? null
      : `Use a whole number from ${MIN_RUNS} to ${MAX_RUNS}.`;
  const bad = form.folders.map((folder) => lineError(folder, GRANT_MAX)).find((error) => error !== null);
  const folders =
    form.folders.length > GRANTS_MAX ? `Use at most ${GRANTS_MAX} folders.` : (bad ?? null);
  return { ...(model ? { model } : {}), ...(department ? { department } : {}), ...(maxRuns ? { maxRuns } : {}), ...(folders ? { folders } : {}) };
}

const sameList = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((item, index) => item === b[index]);

/** Only the fields that changed. An empty model or department clears it (null). */
export function buildAgentPatch(agent: Agent, form: AgentForm): AgentFormPatch {
  const model = form.model.trim() === "" ? null : form.model.trim();
  const department = form.department.trim() === "" ? null : form.department.trim();
  return {
    ...(form.tier !== agent.tier ? { tier: form.tier } : {}),
    ...(department !== agent.department ? { department } : {}),
    ...(Number(form.maxRuns) !== agent.maxRuns ? { maxRuns: Number(form.maxRuns) } : {}),
    ...(model !== agent.model ? { model } : {}),
    ...(form.browser !== agent.browser ? { browser: form.browser } : {}),
    ...(sameList(form.folders, agent.folderGrants) ? {} : { folderGrants: form.folders }),
    ...(sameList(form.skillIds, agent.skillIds) ? {} : { skillIds: form.skillIds }),
  };
}

/** The Board link for one agent's tasks. */
export function agentTasksSearch(agentId: string) {
  return { tab: "board", agent: agentId } as const;
}

/** The text a new chat starts with to address one agent. */
export function agentMentionPrompt(agent: Pick<Agent, "name">): string {
  return `@${agent.name}`;
}

/** The body of one create call: empty optional fields are left out. */
export function newAgentFromValues(values: NewAgentValues): NewAgent {
  return {
    name: values.name,
    role: values.role,
    ...(values.reportsTo !== null ? { reportsTo: values.reportsTo } : {}),
    tier: values.tier,
    ...(values.department !== "" ? { department: values.department } : {}),
    ...(values.soul !== "" ? { soul: values.soul } : {}),
  };
}
