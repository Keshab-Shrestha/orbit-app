import type { Agent, Id } from "../api";
import type { Point } from "../automations/geometry";
import { ORG_NODE_H, ORG_NODE_W, ORG_YOU_ID, type OrgLayout } from "./orgLayout";

/** What a drop can land on. A card, the CEO slot, a department box, a band, or nothing (null). */
export type DropTarget =
  | { readonly kind: "you" }
  | { readonly kind: "agent"; readonly id: Id }
  | { readonly kind: "ceo-slot" }
  | { readonly kind: "group"; readonly department: string | null }
  | { readonly kind: "band"; readonly tier: "manager" | "agent" }
  | null;

/** The fields one drop saves, in one `agents.update` call. */
export interface OrgMovePatch {
  readonly tier?: Agent["tier"];
  readonly department?: string | null;
  readonly reportsTo?: Id | null;
}

/** A key per target, to mark the one under the pointer. */
export function targetKey(target: DropTarget): string | null {
  if (target === null) return null;
  switch (target.kind) {
    case "you":
      return ORG_YOU_ID;
    case "agent":
      return target.id;
    case "ceo-slot":
      return "ceo-slot";
    case "group":
      return `department:${target.department ?? ""}`;
    case "band":
      return `band:${target.tier}`;
  }
}

/** Every agent below `agentId`, at any depth. */
export function descendantsOf(agents: ReadonlyArray<Agent>, agentId: Id): ReadonlySet<Id> {
  const found = new Set<Id>();
  const queue: Id[] = [agentId];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const agent of agents) {
      if (agent.reportsTo === id && !found.has(agent.id) && agent.id !== agentId) {
        found.add(agent.id);
        queue.push(agent.id);
      }
    }
  }
  return found;
}

const changes = (agent: Agent, patch: OrgMovePatch) =>
  (Object.keys(patch) as Array<keyof OrgMovePatch>).some((key) => agent[key] !== patch[key]);

/**
 * The patch a drop saves, or null when the drop is not allowed: on itself, on a card that is not
 * a manager or the CEO, on a descendant (a loop), or when nothing would change. The server has the last word.
 */
export function dropPatch(agents: ReadonlyArray<Agent>, agentId: Id, target: DropTarget): OrgMovePatch | null {
  const agent = agents.find((candidate) => candidate.id === agentId);
  if (!agent || target === null) return null;
  const ceo = agents.find((candidate) => candidate.tier === "ceo") ?? null;
  const bossId = ceo && ceo.id !== agentId ? ceo.id : null;
  const patch = ((): OrgMovePatch | null => {
    switch (target.kind) {
      case "you":
        return { reportsTo: null };
      case "ceo-slot":
        return ceo === null ? { tier: "ceo", reportsTo: null } : null;
      case "band":
        return target.tier === "manager" ? { tier: "manager", reportsTo: bossId } : { tier: "agent", reportsTo: null };
      case "group":
        return { tier: "manager", reportsTo: bossId, department: target.department };
      case "agent": {
        const to = agents.find((candidate) => candidate.id === target.id);
        if (!to || to.id === agentId) return null;
        if (to.tier === "manager") return { tier: "agent", reportsTo: to.id, department: to.department };
        return to.tier === "ceo" ? { tier: "manager", reportsTo: to.id } : null;
      }
    }
  })();
  if (!patch || !changes(agent, patch)) return null;
  if (patch.reportsTo && descendantsOf(agents, agentId).has(patch.reportsTo)) return null;
  return patch;
}

export const isValidDrop = (agents: ReadonlyArray<Agent>, agentId: Id, target: DropTarget): boolean =>
  dropPatch(agents, agentId, target) !== null;

type Box = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

/** The target under a world-space point. Cards first, then the CEO slot, department boxes, bands. */
export function targetAt(world: Point, layout: OrgLayout): DropTarget {
  const inside = (box: Box) => world.x >= box.x && world.x <= box.x + box.width && world.y >= box.y && world.y <= box.y + box.height;
  const card = (p: Point) => inside({ ...p, width: ORG_NODE_W, height: ORG_NODE_H });
  if (card(layout.you)) return { kind: "you" };
  for (const [id, p] of Object.entries(layout.positions)) if (card(p)) return { kind: "agent", id };
  if (layout.ceoSlot && card(layout.ceoSlot)) return { kind: "ceo-slot" };
  const group = layout.groups.find((candidate) => candidate.kind === "department" && inside(candidate));
  if (group) return { kind: "group", department: group.department };
  const band = layout.bands.find((candidate) => inside(candidate));
  return band && band.tier !== "ceo" ? { kind: "band", tier: band.tier } : null;
}
