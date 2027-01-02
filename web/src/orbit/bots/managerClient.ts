import { useSyncExternalStore } from "react";

export interface Manager {
  readonly id: string;
  readonly name: string;
  readonly rules: string;
  readonly skills: ReadonlyArray<string>;
  readonly preferences: ReadonlyArray<string>;
  /** Preferences that the lead proposed and the owner has not decided. */
  readonly proposals: ReadonlyArray<string>;
  /** How the bot talks and decides. */
  readonly personality: string;
  /** What its jobs taught it, and the lessons that wait for the owner. */
  readonly lessons: ReadonlyArray<string>;
  readonly lessonProposals: ReadonlyArray<string>;
  readonly lessonScores: ReadonlyArray<LessonScore>;
  /** The jobs that Orbit counted, and how the owner rated them. The rest is not rated. */
  readonly jobs: { readonly total: number; readonly good: number; readonly fix: number };
  /** The codes of lessons that a lead passed on. */
  readonly taught: ReadonlyArray<string>;
  /** The Crew agent that works as this specialist. */
  readonly agentId?: string;
  /** What Orbit last wrote into the soul of that agent. */
  readonly synced?: string;
}
/** How the jobs went whose plan used a lesson. The rest of `used` is not rated. */
export interface LessonScore {
  readonly line: string;
  readonly code: string;
  readonly used: number;
  readonly good: number;
  readonly bad: number;
  /** In how many bad jobs the same trouble came back. */
  readonly again: number;
  /** It went badly too often, so the bot does not use it now. */
  readonly resting: boolean;
}
/** A way of working that a bot wrote from experience. `for` holds the bots that use it, or null for every bot. */
export interface LearnedSkill {
  readonly id: string;
  readonly name: string;
  readonly when: string;
  readonly steps: string;
  readonly by: string;
  readonly for: ReadonlyArray<string> | null;
  readonly state: "waiting" | "kept";
}
export interface ManagerAssignment {
  readonly project: string;
  readonly manager: string;
  readonly lead: boolean;
}
/** A helper that did enough good jobs to lead a project. The owner decides. */
export interface Promotion {
  readonly project: string;
  readonly manager: string;
  readonly good: number;
  readonly fix: number;
}
export interface Team {
  readonly promotions: ReadonlyArray<Promotion>;
  readonly managers: ReadonlyArray<Manager>;
  readonly assignments: ReadonlyArray<ManagerAssignment>;
  readonly learnedSkills: ReadonlyArray<LearnedSkill>;
}

export type ManagerFields =
  | { readonly action: "list" }
  | { readonly action: "new"; readonly project: string; readonly name: string }
  | { readonly action: "assign"; readonly project: string; readonly from: string }
  | { readonly action: "assign"; readonly project: string; readonly manager: string }
  | { readonly action: "raise"; readonly manager: string; readonly name?: string; readonly personality: string; readonly skills: string[]; readonly preferences: string[]; readonly lessons: string[]; readonly rules?: string }
  | { readonly action: "add"; readonly project: string; readonly manager?: string; readonly name?: string }
  | { readonly action: "remove" | "lead"; readonly project: string; readonly manager: string }
  | { readonly action: "link"; readonly manager: string; readonly agent: string; readonly soul: string }
  | { readonly action: "decide"; readonly manager: string; readonly preference: string; readonly approve: boolean; readonly kind?: "preference" | "lesson" }
  /** The owner keeps the lead. Orbit does not suggest this helper again. */
  | { readonly action: "decide"; readonly kind: "lead"; readonly project: string; readonly manager: string }
  /** `preference` holds the id of the skill. */
  | { readonly action: "decide"; readonly kind: "skill"; readonly preference: string; readonly approve: boolean };

const NEW_MANAGER = { personality: "", lessons: [], lessonProposals: [], lessonScores: [], taught: [], jobs: { total: 0, good: 0, fix: 0 } };

export async function managerRequest(fields: ManagerFields): Promise<Team> {
  const response = await fetch("/api/rag/managers", {
    signal: AbortSignal.timeout(9000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
    cache: "no-store",
    redirect: "error",
  });
  const text = await response.text();
  const value = (text.startsWith("{") ? JSON.parse(text) : {}) as Partial<Team> & { error?: string };
  if (!response.ok || !value.managers || !value.assignments) throw new Error(value.error ?? "Managers are not available. Restart Orbit web and try again.");
  // A service that started before an update does not send the newer fields.
  const managers = value.managers.map((manager) => ({ ...NEW_MANAGER, ...manager }));
  return { managers, assignments: value.assignments, learnedSkills: value.learnedSkills ?? [], promotions: value.promotions ?? [] };
}

// Every view of the team shows a change at once, whichever view made it.
const NO_TEAM: Team = { managers: [], assignments: [], learnedSkills: [], promotions: [] };
/** A bot learns in the background, so the list is read again from time to time. */
const REFRESH_MS = 20_000;
let team = NO_TEAM;
let seen = "";
let timer: ReturnType<typeof setInterval> | undefined;
const views = new Set<() => void>();
export function shareTeam(next: Team): void {
  const text = JSON.stringify(next);
  if (text === seen) return;
  seen = text;
  team = next;
  for (const view of views) view();
}
// The next round tries again, so a missed round needs no message.
const refresh = () => {
  if (!document.hidden) managerRequest({ action: "list" }).then(shareTeam).catch(() => undefined);
};
const subscribe = (view: () => void) => {
  if (views.size === 0) {
    refresh();
    timer = setInterval(refresh, REFRESH_MS);
  }
  views.add(view);
  return () => {
    views.delete(view);
    if (views.size === 0) clearInterval(timer);
  };
};
/** The bots, where they work and what waits for the owner. */
export const useTeam = (): Team => useSyncExternalStore(subscribe, () => team);
