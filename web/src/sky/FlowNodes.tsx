import { Clock, Hand, Plus, Zap } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { WorkflowStep } from "../orbit/api";
import { formatRunTime, triggerWords } from "../orbit/automations/format";
import { ADD_SIZE, NODE_H, NODE_W, TRIGGER_ID, arrowPoints, linkPath, type Point } from "../orbit/automations/geometry";
import type { AddNodeProps, NodeRunState, StepNodeProps, TriggerNodeProps } from "../orbit/automations/nodes";
import { linkSources } from "../orbit/workflows/workflowGraph";
import { Craft } from "./Craft";
import { nameHue } from "./hues";
import type { SkyState } from "./skyLayout";

const WORD: Record<NodeRunState, string> = { waiting: "", running: "Working", ok: "Done", failed: "Failed", skipped: "Skipped" };
const ICON = { schedule: Clock, event: Zap, manual: Hand } as const;
const LIGHTS = 16;

type NodeProps = Pick<StepNodeProps, "position" | "selected" | "draggable" | "handlers"> & {
  readonly id: string;
  readonly kind: "start" | "step";
  readonly label: string;
  readonly title: string;
  readonly state?: NodeRunState;
  readonly children: ReactNode;
};

/** A body on the path with a label under it. */
function FlowNode({ id, kind, label, title, position, selected, draggable, handlers, state, children }: NodeProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={selected}
      title={title}
      data-node-id={id}
      data-x={position.x}
      data-y={position.y}
      data-kind={kind}
      data-state={state}
      data-draggable={draggable || undefined}
      className="flow-node"
      style={{ transform: `translate(${position.x}px, ${position.y}px)`, width: NODE_W, height: NODE_H }}
      {...handlers}
    >
      {children}
    </div>
  );
}

/** The start of the path: one bright beacon. */
export function FlowTrigger({ trigger, lastRunAt, ...node }: TriggerNodeProps) {
  const Icon = ICON[trigger.kind];
  const words = triggerWords(trigger);
  const text = `${words.text} ${words.mono ?? ""}`.trim();
  const lastRun = lastRunAt ? `Last run ${formatRunTime(lastRunAt)}` : "Not run yet";
  return (
    <FlowNode id={TRIGGER_ID} kind="start" label={`Trigger. ${text}. ${lastRun}`} title={text} {...node}>
      <span className="flow-start" aria-hidden><Icon size={26} /></span>
      <span className="flow-label"><strong>{text}</strong><span>{lastRun}</span></span>
    </FlowNode>
  );
}

const CRAFT_STATE: Record<NodeRunState, SkyState> = { waiting: "idle", running: "working", ok: "idle", failed: "failed", skipped: "idle" };

/** One step: the craft of its agent on a dock. */
export function FlowStep({ number, step, agentName, look = { craft: "rocket", hue: nameHue(agentName) }, runState = "waiting", ...node }: StepNodeProps) {
  return (
    <FlowNode id={step.id} kind="step" state={runState} label={`Step ${number}, ${agentName}. ${step.prompt}`} title={step.prompt} {...node}>
      <span className="flow-dock" aria-hidden style={{ "--hue": look.hue } as CSSProperties}><Craft kind={look.craft} size={66} state={CRAFT_STATE[runState]} /><b>{number}</b></span>
      <span className="flow-label">
        <strong>{agentName}{WORD[runState] && <em>{WORD[runState]}</em>}</strong>
        <span>{step.prompt || "No task yet."}</span>
      </span>
    </FlowNode>
  );
}

export function FlowAdd({ first, position, onAdd }: AddNodeProps) {
  return (
    <button
      type="button"
      className="flow-add"
      data-node-id="add"
      aria-label={first ? "Add first step" : "Add step"}
      onPointerDown={(event) => event.stopPropagation()}
      {...(onAdd ? { onClick: onAdd } : {})}
      style={{ transform: `translate(${position.x}px, ${position.y}px)`, width: ADD_SIZE, height: ADD_SIZE }}
    >
      <Plus aria-hidden size={20} />
      <span>{first ? "Add first step" : "Add step"}</span>
    </button>
  );
}

const center = (position: Point): Point => ({ x: position.x + NODE_W / 2, y: position.y + NODE_H / 2 });

/** The point at `t` on the curve that linkPath draws. */
function pointOn(from: Point, to: Point, t: number): Point {
  const pull = Math.min(160, Math.max(40, Math.abs(to.x - from.x) / 2));
  const u = 1 - t;
  const mix = (a: number, b: number, c: number, d: number) => u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * d;
  return { x: mix(from.x, from.x + pull, to.x - pull, to.x), y: mix(from.y, from.y, to.y, to.y) };
}

/** One path from the beacon through each step. Light moves along a part while its step works. */
export function FlowLinks({ steps, positions, addPosition, runStates }: {
  readonly ids: ReadonlyArray<string>;
  readonly steps: ReadonlyArray<WorkflowStep>;
  readonly positions: Readonly<Record<string, Point>>;
  readonly addPosition: Point | null;
  readonly runStates: Readonly<Record<string, NodeRunState>>;
}) {
  const sources = linkSources(steps, TRIGGER_ID);
  const links = steps.flatMap(({ id }) => (sources.get(id) ?? [TRIGGER_ID]).flatMap((source) => {
    const start = positions[source];
    const end = positions[id];
    return start && end ? [{ key: source + "-" + id, from: center(start), to: center(end), state: runStates[id] ?? "waiting" }] : [];
  }));
  const last = positions[steps.at(-1)?.id ?? TRIGGER_ID];
  return (
    <svg aria-hidden className="flow-links" width="1" height="1">
      {last && addPosition && (
        <path className="flow-draft" d={linkPath(center(last), { x: addPosition.x, y: addPosition.y + ADD_SIZE / 2 })} />
      )}
      {links.map(({ key, from, to, state }) => (
        <g key={key} data-link={key} data-state={state}>
          <path className="flow-glow" d={linkPath(from, to)} />
          <path d={linkPath(from, to)} />
          <polygon points={arrowPoints(pointOn(from, to, 0.46), pointOn(from, to, 0.52), 9)} />
          {state === "running" && Array.from({ length: LIGHTS }, (_, index) => {
            const { x, y } = pointOn(from, to, (index + 0.5) / LIGHTS);
            return <circle key={index} cx={x} cy={y} r={3.5} style={{ animationDelay: `${(index / LIGHTS) * 1.6}s` }} />;
          })}
        </g>
      ))}
    </svg>
  );
}
