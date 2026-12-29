import type { AgentLook } from "../../sky/teams";
import type { HTMLAttributes } from "react";

import type { WorkflowStep, WorkflowTrigger } from "../api";
import type { Point } from "./geometry";

/** How a node stands in a test run. "waiting" shows nothing. */
export type NodeRunState = "waiting" | "running" | "ok" | "failed" | "skipped";

/** Pointer and key handlers the canvas gives to a node. */
export type NodeHandlers = Pick<
  HTMLAttributes<HTMLDivElement>,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onKeyDown"
>;

export interface TriggerNodeProps {
  readonly trigger: WorkflowTrigger;
  readonly lastRunAt: string | null;
  readonly position: Point;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly handlers?: NodeHandlers;
}

export interface StepNodeProps {
  /** 1-based number shown in the badge. */
  readonly number: number;
  readonly step: WorkflowStep;
  readonly agentName: string;
  readonly look?: AgentLook | undefined;
  readonly position: Point;
  readonly selected: boolean;
  readonly draggable: boolean;
  readonly runState?: NodeRunState;
  readonly handlers?: NodeHandlers;
}

export interface AddNodeProps {
  readonly first?: boolean;
  readonly position: Point;
  readonly onAdd?: () => void;
}
