import type { HubSkill } from "../api";

export type HubState = "installed" | "pending" | "available";

export function hubState(skill: HubSkill): HubState {
  if (skill.installed) return "installed";
  return skill.pending ? "pending" : "available";
}

export const HUB_STATE_WORD: Record<HubState, string> = {
  installed: "Installed",
  pending: "Waiting for review",
  available: "Not installed",
};

export function splitHub(skills: ReadonlyArray<HubSkill>): Record<HubState, ReadonlyArray<HubSkill>> {
  return {
    installed: skills.filter((skill) => hubState(skill) === "installed"),
    pending: skills.filter((skill) => hubState(skill) === "pending"),
    available: skills.filter((skill) => hubState(skill) === "available"),
  };
}

/** True when a new skill cannot be installed. */
export const atLimit = (installed: number, max: number): boolean => installed >= max;

const FLAG_WORD = {
  "name-clash": "Name clash",
  shell: "Runs commands",
  network: "Uses the network",
  "writes-files": "Writes files",
} as const;

export const flagWord = (kind: keyof typeof FLAG_WORD): string => FLAG_WORD[kind];
