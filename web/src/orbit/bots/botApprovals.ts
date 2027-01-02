import type { LearnedSkill, ManagerFields, Team } from "./managerClient";
import { waitingLines } from "./guideModel";
import type { Bot } from "./useBots";

export const usersOf = (team: Team, skill: LearnedSkill): string =>
  skill.for === null ? "every bot" : skill.for.map((id) => team.managers.find((manager) => manager.id === id)?.name ?? "a former bot").join(", ");

/** One thing that a bot wants and the owner decides. */
export interface BotApproval {
  readonly id: string;
  readonly type: "Skills" | "Lessons" | "Preferences" | "New leads";
  /** The bot that asks, or the helper that could lead. */
  readonly manager: string;
  readonly title: string;
  readonly detail: string;
  readonly yes: { readonly label: string; readonly send: ManagerFields };
  readonly no: { readonly label: string; readonly send: ManagerFields };
}

/** What the bots wait for, without the lines of the project guides. */
export function botApprovals(team: Team, bots: ReadonlyArray<Bot>): BotApproval[] {
  const nameOf = (id: string) => team.managers.find((manager) => manager.id === id)?.name ?? "A former bot";
  const decision = (send: (approve: boolean) => ManagerFields) => ({ yes: { label: "Approve", send: send(true) }, no: { label: "Dismiss", send: send(false) } });
  return [
    ...team.learnedSkills.filter((skill) => skill.state === "waiting").map((skill): BotApproval => ({
      id: `skill:${skill.id}`, type: "Skills", manager: skill.by, title: skill.name,
      detail: `${nameOf(skill.by)} made this for ${usersOf(team, skill)}.\nWhen: ${skill.when}\nSteps: ${skill.steps}`,
      ...decision((approve) => ({ action: "decide", kind: "skill", preference: skill.id, approve })),
    })),
    ...team.managers.flatMap((manager) => manager.lessonProposals.map((line): BotApproval => ({
      id: `lesson:${manager.id}:${line}`, type: "Lessons", manager: manager.id, title: line, detail: `${manager.name} learned this from a job. Its list of lessons is full.`,
      ...decision((approve) => ({ action: "decide", kind: "lesson", manager: manager.id, preference: line, approve })),
    }))),
    ...team.managers.flatMap((manager) => manager.proposals.map((line): BotApproval => ({
      id: `preference:${manager.id}:${line}`, type: "Preferences", manager: manager.id, title: line, detail: `${manager.name} wants to remember this about you.`,
      ...decision((approve) => ({ action: "decide", kind: "preference", manager: manager.id, preference: line, approve })),
    }))),
    ...team.promotions.flatMap(({ project, manager, good, fix }): BotApproval[] => {
      const bot = bots.find((row) => row.project === project);
      return bot ? [{
        id: `lead:${project}:${manager}`, type: "New leads", manager, title: `${nameOf(manager)} could lead ${bot.projectName}`,
        detail: `${good} of its jobs there were good${fix ? `, and ${fix} needed a fix` : ""}. ${bot.name} leads now and would become a helper.`,
        yes: { label: "Make lead", send: { action: "lead", project, manager } },
        no: { label: "Keep the lead", send: { action: "decide", kind: "lead", project, manager } },
      }] : [];
    }),
  ];
}

/** How many suggestions of one bot wait. */
export const waitingFor = (team: Team, manager: string): number => botApprovals(team, []).filter((row) => row.manager === manager).length;

export const guideApprovals = (bots: ReadonlyArray<Bot>) => bots.flatMap((bot) => waitingLines(bot).map((line) => ({ bot, line })));
