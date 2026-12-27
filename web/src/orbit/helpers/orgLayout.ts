import type { Agent, AgentTier, Id } from "../api";
import { type Point, type Rect, type Size } from "../automations/geometry";

export const ORG_NODE_W = 176;
export const ORG_NODE_H = 88;
const GAP_X = 32;
const GAP_Y = 40;
const GROUP_PAD = 16;
const ROW_STEP = ORG_NODE_H + 20;
const BAND_GAP = 24;
const BAND_PAD = 16;
const BAND_LABEL_W = 104;
/** Room above the cards of a band for the label of a group box. */
const GROUP_LABEL_H = 28;
const BAND_H = ORG_NODE_H + GROUP_LABEL_H + 2 * 12;
const COLUMN = ORG_NODE_W + GAP_X;
/** Id of the "You" card in edges and drop targets. Not an agent id. */
export const ORG_YOU_ID = "__you__";
export const NO_DEPARTMENT = "No department";
export const UNASSIGNED = "Unassigned";

export interface OrgEdge {
  readonly from: Id;
  readonly to: Id;
}

/** One horizontal row of a tier, as wide as the whole chart. */
export interface OrgBand {
  readonly tier: AgentTier;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A labelled box in a band: a department of managers, or the agents that have no manager. */
export interface OrgGroup {
  readonly key: string;
  readonly kind: "department" | "unassigned";
  readonly label: string;
  /** The department a drop on the box assigns. Null for "No department" and for "Unassigned". */
  readonly department: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface OrgLayout {
  /** Top-left of each agent card, in world space. */
  readonly positions: Readonly<Record<Id, Point>>;
  /** Top-left of the "You" card, centred above the CEO row. */
  readonly you: Point;
  /** Top-left of the empty CEO slot. Null when an agent is the CEO. */
  readonly ceoSlot: Point | null;
  readonly bands: ReadonlyArray<OrgBand>;
  readonly groups: ReadonlyArray<OrgGroup>;
  readonly edges: ReadonlyArray<OrgEdge>;
}

const BAND_LABELS: ReadonlyArray<readonly [AgentTier, string]> = [
  ["ceo", "CEO"],
  ["manager", "Managers"],
  ["agent", "Agents"],
];

// Leave room for the zoom controls below the fitted chart.
const room = (view: Size) => ({
  width: Math.max(1, view.width - 32),
  height: Math.max(1, view.height - 76),
});

export function fitOrg(bounds: Rect, view: Size) {
  const space = room(view);
  const k = Math.min(1, space.width / bounds.width, space.height / bounds.height);
  return {
    x: (view.width - bounds.width * k) / 2 - bounds.x * k,
    y: 16 + (space.height - bounds.height * k) / 2 - bounds.y * k,
    k,
  };
}

// Pick the shallowest grid that maximises the displayed size of the cards.
// Each manager retains a separate block of columns, including empty managers.
function teamRows(counts: number[], view: Size) {
  const space = room(view);
  let best = 1;
  let scale = 0;
  const max = Math.max(1, ...counts);
  for (let rows = 1; rows <= max; rows++) {
    const columns = counts.reduce((sum, n) => sum + Math.max(1, Math.ceil(n / rows)), 0);
    const width = BAND_LABEL_W + 2 * BAND_PAD + columns * COLUMN - GAP_X;
    const height = ORG_NODE_H + GAP_Y + 3 * BAND_H + 2 * BAND_GAP + (rows - 1) * ROW_STEP;
    const fit = Math.min(1, space.width / width, space.height / height);
    if (fit > scale) {
      best = rows;
      scale = fit;
    }
    if (space.height / height <= scale) break;
  }
  return best;
}

export function layoutOrg(agents: ReadonlyArray<Agent>, view?: Size): OrgLayout {
  const ceo = agents.find((agent) => agent.tier === "ceo") ?? null;
  // A second "ceo" (the server refuses it) is shown as a manager, so no card is lost.
  const managers = agents.filter((agent) => agent.tier === "manager" || (agent.tier === "ceo" && agent !== ceo));
  const managerIds = new Set(managers.map((manager) => manager.id));
  const workers = agents.filter((agent) => agent.tier === "agent");
  const under = (managerId: Id) => workers.filter((worker) => worker.reportsTo === managerId);
  const unassigned = workers.filter((worker) => worker.reportsTo === null || !managerIds.has(worker.reportsTo));

  const departments: Array<string | null> = [];
  for (const manager of managers) if (manager.department !== null && !departments.includes(manager.department)) departments.push(manager.department);
  if (managers.some((manager) => manager.department === null)) departments.push(null);

  const counts = managers.map(manager => under(manager.id).length);
  if (unassigned.length) counts.push(unassigned.length);
  const rows = view ? teamRows(counts, view) : 1;
  const extraHeight = (rows - 1) * ROW_STEP;
  const originX = BAND_LABEL_W + BAND_PAD;
  const bandTop = (index: number) => ORG_NODE_H + GAP_Y + index * (BAND_H + BAND_GAP);
  const cardY = (index: number) => bandTop(index) + GROUP_LABEL_H + 12;
  const boxY = (index: number) => bandTop(index) + 8;
  const boxH = BAND_H - 16;

  const positions: Record<Id, Point> = {};
  const groups: OrgGroup[] = [];
  const colX = (column: number) => originX + column * COLUMN;
  let column = 0;
  const placeTeam = (team: readonly Agent[]) => {
    const span = Math.max(1, Math.ceil(team.length / rows));
    team.forEach((worker, i) => {
      positions[worker.id] = {
        x: colX(column + i % span),
        y: cardY(2) + Math.floor(i / span) * ROW_STEP,
      };
    });
    return span;
  };

  for (const department of departments) {
    const startColumn = column;
    for (const manager of managers.filter((candidate) => candidate.department === department)) {
      const span = placeTeam(under(manager.id));
      const centre = colX(column) + ((span - 1) * COLUMN) / 2;
      positions[manager.id] = { x: centre, y: cardY(1) };
      column += span;
    }
    groups.push({
      key: `department:${department ?? ""}`,
      kind: "department",
      label: department ?? NO_DEPARTMENT,
      department,
      x: colX(startColumn) - GROUP_PAD / 2,
      y: boxY(1),
      width: (column - startColumn) * COLUMN - GAP_X + GROUP_PAD,
      height: boxH,
    });
  }
  if (unassigned.length > 0) {
    const startColumn = column;
    column += placeTeam(unassigned);
    groups.push({
      key: "unassigned",
      kind: "unassigned",
      label: UNASSIGNED,
      department: null,
      x: colX(startColumn) - GROUP_PAD / 2,
      y: boxY(2),
      width: (column - startColumn) * COLUMN - GAP_X + GROUP_PAD,
      height: boxH + extraHeight,
    });
  }

  const columns = Math.max(1, column);
  const contentEnd = colX(columns) - GAP_X;
  const centreX = (originX + contentEnd) / 2 - ORG_NODE_W / 2;
  const ceoPoint: Point = { x: centreX, y: cardY(0) };
  if (ceo) positions[ceo.id] = ceoPoint;
  const width = contentEnd + BAND_PAD;
  const bands = BAND_LABELS.map(
    ([tier, label], i): OrgBand => ({ tier, label, x: 0, y: bandTop(i), width, height: BAND_H + (tier === "agent" ? extraHeight : 0) }),
  );

  const present = new Set(agents.map((agent) => agent.id));
  const edges: OrgEdge[] = [];
  const roots = agents.filter((agent) => agent.reportsTo === null || !present.has(agent.reportsTo));
  for (const root of ceo ? [ceo] : roots) edges.push({ from: ORG_YOU_ID, to: root.id });
  for (const agent of agents) if (agent.reportsTo !== null && present.has(agent.reportsTo)) edges.push({ from: agent.reportsTo, to: agent.id });

  return { positions, you: { x: centreX, y: 0 }, ceoSlot: ceo ? null : ceoPoint, bands, groups, edges };
}

/** Use one horizontal rail for each set of reports, with vertical drops to cards. */
export function orgEdgePath(from: Point, to: Point, firstRowY?: number, emptyCeo?: Point | null): { readonly path: string; readonly tip: Point; readonly tail: Point } {
  const start = { x: from.x + ORG_NODE_W / 2, y: from.y + ORG_NODE_H };
  let lead = `M ${start.x} ${start.y}`;
  let railStart = start.y;
  if (emptyCeo && start.y < emptyCeo.y && to.y > emptyCeo.y + ORG_NODE_H) {
    // Preserve the empty drop target. Rejoin the reporting rail below it.
    const side = emptyCeo.x - GAP_X / 2;
    const above = emptyCeo.y - GAP_Y / 2;
    railStart = emptyCeo.y + ORG_NODE_H + GAP_Y / 2;
    lead += ` V ${above} H ${side} V ${railStart}`;
  }
  if (firstRowY !== undefined && to.y > firstRowY && from.y < firstRowY) {
    // Feed lower rows through the empty gutter, never through another card.
    const gutter = to.x - GAP_X / 2;
    const cross = firstRowY - 20;
    const tip = {x: to.x - 2, y: to.y + ORG_NODE_H / 2};
    const tail = {x: gutter, y: tip.y};
    return {path: `${lead} V ${cross} H ${gutter} V ${tip.y} H ${tip.x}`, tip, tail};
  }
  const tip = { x: to.x + ORG_NODE_W / 2, y: to.y - 2 };
  const cross = firstRowY === to.y && from.y < to.y ? to.y - 20 : (railStart + tip.y) / 2;
  const path = `${lead} V ${cross} H ${tip.x} V ${tip.y}`;
  return { path, tip, tail: { x: tip.x, y: cross } };
}
