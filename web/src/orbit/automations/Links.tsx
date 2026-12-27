import type { ReactElement } from "react";

import type { WorkflowStep } from "../api";
import { linkSources } from "../workflows/workflowGraph";

import { ADD_ID, TRIGGER_ID, arrowPoints, inPort, linkPath, outPort, type Point } from "./geometry";
import type { NodeRunState } from "./nodes";
import "./automations.css";

const ARROW_SIZE = 9;
const PORT_GAP = 7;
const ADD_RADIUS = 24;

export interface LinksProps {
  /** Node ids from left to right: the trigger first, then the steps. */
  readonly ids: ReadonlyArray<string>;
  /** The steps. A step is linked from each step it waits for, or from the trigger when it starts at once (ADR-114). */
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly positions: Readonly<Record<string, Point>>;
  /** Position of the "+" node, or null when it is hidden. */
  readonly addPosition: Point | null;
  readonly runStates: Readonly<Record<string, NodeRunState>>;
}

/** The curves between nodes. Drawn in world space, under the nodes. */
export function Links({ ids, steps, positions, addPosition, runStates }: LinksProps) {
  const links: ReactElement[] = [];
  const sources = linkSources(steps, TRIGGER_ID);
  for (const id of ids) {
    if (id === TRIGGER_ID) continue;
    for (const prev of sources.get(id) ?? [TRIGGER_ID]) {
      const from = positions[prev];
      const to = positions[id];
      if (!from || !to) continue;
      const state = runStates[id] ?? "waiting";
      const start = outPort(from);
      const end = inPort(to);
      const tip = { x: end.x - PORT_GAP, y: end.y };
      const path = linkPath(start, tip);
      links.push(
        <g key={`${prev}-${id}`} data-link={`${prev}-${id}`}>
          <path className="orbit-link" data-state={state} d={path} />
          <polygon className="orbit-arrow" data-state={state} points={arrowPoints({ x: tip.x - 24, y: tip.y }, tip, ARROW_SIZE)} />
        </g>,
      );
    }
  }
  const lastId = ids[ids.length - 1];
  const last = lastId ? positions[lastId] : undefined;
  if (addPosition && last) {
    const start = outPort(last);
    const tip = { x: addPosition.x - 2, y: addPosition.y + ADD_RADIUS };
    links.push(
      <g key="to-add" data-link={`${lastId}-${ADD_ID}`}>
        <path className="orbit-link" data-draft="true" d={linkPath(start, tip)} />
      </g>,
    );
  }
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
      width="1"
      height="1"
    >
      {links}
    </svg>
  );
}
