import type { Agent, Id } from "../api";

export interface OrgNode {
  readonly agent: Agent;
  readonly reports: ReadonlyArray<OrgNode>;
}

/**
 * Builds the manager-to-reports forest. An agent whose manager is missing (removed) is a root.
 * A cycle never loops: a node is placed once, and the rest of the cycle become roots.
 */
export function buildOrgTree(agents: ReadonlyArray<Agent>): ReadonlyArray<OrgNode> {
  const byId = new Map(agents.map((agent) => [agent.id, agent] as const));
  const placed = new Set<Id>();
  const build = (agent: Agent): OrgNode => {
    placed.add(agent.id);
    const reports = agents
      .filter((other) => other.reportsTo === agent.id && !placed.has(other.id))
      .map(build);
    return { agent, reports };
  };
  const roots = agents.filter((agent) => agent.reportsTo === null || !byId.has(agent.reportsTo));
  const forest = roots.filter((root) => !placed.has(root.id)).map(build);
  // Cycle members are not reachable from a root. Show each as a root.
  const lost: OrgNode[] = [];
  for (const agent of agents) if (!placed.has(agent.id)) lost.push(build(agent));
  return [...forest, ...lost];
}

/** Number of agents under a node, at any depth. */
export function countReports(node: OrgNode): number {
  return node.reports.reduce((sum, child) => sum + 1 + countReports(child), 0);
}

/** Ids that may become the manager of `agentId`: everyone except itself and its own reports. */
export function managerChoices(agents: ReadonlyArray<Agent>, agentId: Id): ReadonlyArray<Agent> {
  const blocked = new Set<Id>([agentId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const agent of agents) {
      if (agent.reportsTo !== null && blocked.has(agent.reportsTo) && !blocked.has(agent.id)) {
        blocked.add(agent.id);
        grew = true;
      }
    }
  }
  return agents.filter((agent) => !blocked.has(agent.id));
}
