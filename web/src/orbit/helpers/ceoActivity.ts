import type { Agent, Skill } from "../api";

// ADR-181 (S5c). What the CEO made at once: its agents and its skills, so the owner can see them in one place and remove any. Pure rules, no hooks.

export type CeoItemKind = "agent" | "skill";

export interface CeoItem {
  readonly kind: CeoItemKind;
  readonly id: string;
  readonly name: string;
  /** One line: the role and the manager of an agent, or the description of a skill and who has it. */
  readonly detail: string;
}

const join = (parts: ReadonlyArray<string | null>): string => parts.filter((part): part is string => part !== null && part !== "").join(" · ");

/** The agents of the CEO (in the order of the list), then its own skills. Agents and skills of the owner do not show. */
export function ceoActivity(agents: ReadonlyArray<Agent>, skills: ReadonlyArray<Skill>): ReadonlyArray<CeoItem> {
  const nameOf = new Map(agents.map((agent) => [agent.id, agent.name]));
  const madeAgents = agents
    .filter((agent) => agent.createdBy === "ceo")
    .map((agent): CeoItem => {
      const manager = agent.reportsTo === null ? undefined : nameOf.get(agent.reportsTo);
      return { kind: "agent", id: agent.id, name: agent.name, detail: join([agent.role, manager === undefined ? null : `reports to ${manager}`]) };
    });
  const madeSkills = skills
    .filter((skill) => skill.source === "own" && skill.createdBy === "ceo")
    .map((skill): CeoItem => {
      const owners = skill.agentIds.length;
      return { kind: "skill", id: skill.id, name: skill.name, detail: join([skill.description, owners === 0 ? "no agent has it" : `given to ${owners} ${owners === 1 ? "agent" : "agents"}`]) };
    });
  return [...madeAgents, ...madeSkills];
}
