// What the chat with a project's lead manager gets from the managers: what the lead learned, and who it can call.
import { lessonsText } from "./LessonScore.ts";
import { GROWTH_RULE, resultsText, type ManagerSkill } from "./ManagerGrowth.ts";
import type { ManagerIdentity } from "./ManagerIdentity.ts";

export interface ProjectManagers {
  readonly lead: ManagerIdentity;
  readonly specialists: ReadonlyArray<ManagerIdentity>;
  /** The names of bots outside this project, so a skill can go to one of them. */
  readonly others: ReadonlyArray<string>;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** True when the owner's text holds the name as a whole word. */
export const calls = (text: string, name: string): boolean =>
  new RegExp(`(^|[^\\p{L}\\p{N}])@?${escape(name)}($|[^\\p{L}\\p{N}])`, "iu").test(text);

/** What a bot is and what it learned. It changes when the owner approves something, so a chat can get it again. */
export const profile = (manager: ManagerIdentity, skills: ReadonlyArray<ManagerSkill>, project: string): string =>
  [
    manager.personality && `Your personality. It sets how you talk and decide, never what you may do:\n${manager.personality}`,
    manager.skills.length && `Skills: ${manager.skills.join(", ")}`,
    manager.preferences.length && `Preferences of the owner that ${manager.name} learned:\n${manager.preferences.map((line) => `- ${line}`).join("\n")}`,
    lessonsText(manager),
    skills.length && `Skills learned from experience:\n${skills.map((skill) => `- ${skill.name}. When: ${skill.when} Steps: ${skill.steps}`).join("\n")}`,
    resultsText(manager.jobs ?? [], project),
  ].filter(Boolean).join("\n");

const LEARNED_LINE = /^[\s*_>-]*Learned[*_]*:[*_]*\s*(\S.*)$/gimu;
/** The preferences that a lead proposes at the end of an answer. */
export const learnedLines = (answer: string): string[] =>
  [...answer.matchAll(LEARNED_LINE)].map(([, line]) => line!.trim()).filter((line) => line.length <= 200).slice(0, 3);

const LEARN_RULE =
  "When the owner states a lasting preference about how they want work done, end your answer with one line `Learned: ...`. The owner approves it before any manager uses it. Never put a project name, a file, a person or a secret in that line.";

/** `first` is true when the chat starts. `known` is the profile that the chat gets or already has. A call for a specialist is added on any turn. */
export function managerNote({ lead, specialists, others }: ProjectManagers, message: string, first: boolean, known: { readonly text: string; readonly changed: boolean }): string {
  const ids = new Set<string>();
  for (const manager of [lead, ...specialists]) {
    if (!manager.id || ids.has(manager.id)) throw new Error("Invalid project manager identity set");
    ids.add(manager.id);
  }
  const start = first && [
    "You are the lead manager of this project. The owner talks only to you here. Specialists report through you.",
    known.text,
    specialists.length && `Specialists of this project, each a separate agent that the owner can call by name: ${specialists.map((s) => s.name).join(", ")}.`,
    others.length > 0 && `Other bots, for a skill that fits one of them: ${others.join(", ")}.`,
    LEARN_RULE,
    GROWTH_RULE,
  ];
  const update = !first && known.changed && `What you know now. It replaces what this chat had before:\n${known.text || "Nothing yet."}`;
  const called = specialists.filter((s) => calls(message, s.name)).map((s) =>
    s.agentId
      ? `The owner calls ${s.name}. Do not answer for ${s.name}. Call the agent tool with action split and one portion for agent ${s.agentId}, with the request and what ${s.name} needs to know as instructions. For a question use proof kind "answer". If Orbit has no such agent, tell the owner to create it on the Crew page.`
      : `The owner calls ${s.name}, who has no agent yet. Do not answer for ${s.name}. Tell the owner to create the agent on the Crew page.`);
  return [...(start || []), update, ...called].filter(Boolean).join("\n\n");
}
