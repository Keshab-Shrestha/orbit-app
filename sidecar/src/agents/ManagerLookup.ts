import { sensitive } from "../rag/continuity.ts";
import type { GoalPortion } from "@orbit/contracts";

import { helperRecord, type HelperLesson, type JobRating, type JobRecord, type SkillDraft } from "./ManagerGrowth.ts";
import { PersistentManagerRegistry } from "./ManagerIdentity.ts";
import { createManagerRuntime } from "./ManagerRuntime.ts";
import { managerNote, profile } from "./ManagerNote.ts";

const CHATS_MAX = 500;
/** What each open chat knows about its bot. After a restart it is empty, and a chat gets the text once more. */
const told = new Map<string, string>();

/** The manager text for one turn of a lead chat. It only reads the registry. Something that the owner approved reaches an open chat with the next message. */
export function leadChatNote(stateDir: string, project: string, thread: string, message: string, first: boolean): string {
  const registry = new PersistentManagerRegistry(`${stateDir}/managers.json`);
  const on = registry.managersForProject(project);
  const lead = on.find((manager) => manager.lead);
  if (!lead) return "";
  const text = profile(lead, registry.skillsOf(lead.id), project);
  const before = told.get(thread);
  // A chat that had a profile must hear that it is empty now.
  const changed = before === undefined ? text !== "" : before !== text;
  told.delete(thread);
  told.set(thread, text);
  if (told.size > CHATS_MAX) told.delete(told.keys().next().value!);
  const here = new Set(on.map((manager) => manager.id));
  const others = [...new Set(registry.list().filter((manager) => !here.has(manager.id)).map((manager) => manager.name))].slice(0, 20);
  return managerNote({ lead, specialists: on.filter((manager) => !manager.lead), others }, message, first, { text, changed });
}

type BotOfProject = { readonly project: string; readonly name: string; readonly rules: string };
function leadOf(stateDir: string, bot: BotOfProject) {
  const { registry, migrate } = createManagerRuntime(stateDir);
  migrate([{ projectId: bot.project, name: bot.name, rules: bot.rules }]);
  return { registry, lead: registry.leadForProject(bot.project) };
}

export interface Learned {
  readonly preferences: ReadonlyArray<string>;
  readonly lessons: ReadonlyArray<string>;
  readonly skills: ReadonlyArray<SkillDraft>;
  readonly helpers: ReadonlyArray<HelperLesson>;
  /** The job whose result the bot answered, or null for another message. */
  readonly job: string | null;
}
/** Keeps what the lead of a project proposed to learn, for the owner to approve. */
export function proposeLearned(stateDir: string, bot: BotOfProject, learned: Learned): void {
  const { registry, lead } = leadOf(stateDir, bot);
  if (!lead) return;
  for (const line of learned.preferences) if (!sensitive(line)) registry.propose(lead.id, line);
  for (const line of learned.lessons) if (!sensitive(line)) registry.proposeLesson(lead.id, line, learned.job ?? undefined);
  // A helper learns only from a job where it did a part. The code checks that, not the model.
  const workers = learned.job === null ? [] : registry.managersForProject(bot.project).filter((m) => !m.lead && m.jobs?.some((row) => row.goal === learned.job));
  for (const { name, line } of learned.helpers) {
    const helper = workers.find((m) => m.name.toLowerCase() === name.toLowerCase());
    if (helper && !sensitive(line)) registry.proposeLesson(helper.id, line, learned.job!);
  }
  for (const skill of learned.skills) if (!sensitive([skill.name, skill.when, skill.steps].join("\n"))) registry.proposeSkill(lead.id, skill);
}

/** What each helper of a project did in one job. A helper works through its own agent. */
const helperParts = (registry: PersistentManagerRegistry, job: JobRecord, portions: ReadonlyArray<GoalPortion>) =>
  registry.managersForProject(job.project).flatMap((m) => {
    const part = m.lead || !m.agentId ? null : helperRecord(job, portions, m.agentId);
    return part ? [[m.id, part] as const] : [];
  });

/** Counts a job for the lead of its project and for the helpers that did a part. Gives the names of those helpers. */
export function recordJob(stateDir: string, bot: BotOfProject, job: JobRecord, portions: ReadonlyArray<GoalPortion> = []): string[] {
  const { registry, lead } = leadOf(stateDir, bot);
  if (!lead) return [];
  registry.recordJob(lead.id, job);
  const helpers = helperParts(registry, job, portions);
  for (const [id, part] of helpers) registry.recordJob(id, part);
  return helpers.map(([id]) => registry.find(id)!.name);
}

/** Saves what the owner said about a finished job. null takes the rating back. */
export function rateJob(stateDir: string, bot: BotOfProject, job: JobRecord, rating: JobRating | null, portions: ReadonlyArray<GoalPortion> = []): void {
  const { registry, lead } = leadOf(stateDir, bot);
  if (lead) registry.rateJob(lead.id, job, rating, helperParts(registry, job, portions));
}

/** The rating of each rated job. */
export const jobRatings = (stateDir: string): ReadonlyMap<string, JobRating> => new PersistentManagerRegistry(`${stateDir}/managers.json`).ratings();
