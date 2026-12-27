import {macDesktop} from "../../lib/macDefaults";
import { useMemo } from "react";
import { createPortal } from "react-dom";

import type { Agent, Id } from "../api";
import { cn } from "../../lib/utils";
import { CanvasSurface } from "../automations/CanvasSurface";
import { arrowPoints, boundsOf, type Rect } from "../automations/geometry";
import { useCanvasSize, useSizedViewport } from "../automations/useViewport";
import { StatusDot } from "../ui";
import type { AgentLoad } from "./agentLoad";
import { agentChip } from "./format";
import { descendantsOf, targetKey, type OrgMovePatch } from "./orgDrop";
import { ORG_NODE_H, ORG_NODE_W, ORG_YOU_ID, fitOrg, layoutOrg, orgEdgePath } from "./orgLayout";
import { useOrgDrag } from "./useOrgDrag";
import "../automations/automations.css";

const ARROW_SIZE = 9;
const HINT_ID = "org-drag-hint";
const CEO_SLOT_KEY = "ceo-slot";

export interface OrgCanvasProps {
  readonly agents: ReadonlyArray<Agent>;
  readonly selectedId: string | null;
  /** The load of each agent. Without it a card shows the stored status. */
  readonly loads?: ReadonlyMap<string, AgentLoad>;
  readonly onSelect: (id: string) => void;
  /** The owner dropped a card: one update with the tier, department and manager it changes. */
  readonly onMove: (agentId: Id, patch: OrgMovePatch) => void;
}

/** Tier chart on an endless canvas: pan, zoom and fit like Automations. Positions are computed, never saved. */
export function OrgCanvas({ agents, selectedId, loads, onSelect, onMove }: OrgCanvasProps) {
  const canvas = useCanvasSize();
  const {size} = canvas;
  const layout = useMemo(() => layoutOrg(agents, size), [agents, size]);
  const firstRowY = Math.min(...agents.filter(a => a.tier === "agent").map(a => layout.positions[a.id]!.y));
  const { positions, you, ceoSlot, bands, groups, edges } = layout;
  const bounds = boundsOf([{ ...you, width: ORG_NODE_W, height: ORG_NODE_H }, ...bands]);
  // Fit again only when the shape of the chart changes, never on a pan or a status change.
  const shape =
    edges.map((edge) => `${edge.from}>${edge.to}`).join(",") +
    `|${Object.keys(positions).join(",")}|${groups.map((group) => group.key).join(",")}|${ceoSlot ? "slot" : ""}`;
  const viewport = useSizedViewport(canvas, shape + `|${size.width}x${size.height}`, bounds, fitOrg);
  const overview = macDesktop && viewport.transform.k < .86;
  const { drag, onPointerDown, consumeDragClick } = useOrgDrag({ agents, layout, viewport, onMove });
  const dragged = drag ? agents.find((agent) => agent.id === drag.agentId) : undefined;
  const over = drag ? targetKey(drag.over) : null;
  const dropLook = (key: string) => (over === key && drag ? (drag.valid ? "ok" : "no") : undefined);
  const roots = edges.filter((edge) => edge.from === ORG_YOU_ID).length;
  const cardBox = (point: { readonly x: number; readonly y: number }) => ({ left: point.x, top: point.y, width: ORG_NODE_W, height: ORG_NODE_H });

  return (
    <CanvasSurface viewport={viewport} testId="org-canvas" layerTestId="org-layer">
      {bands.map((band) => (
        <div
          key={band.tier}
          data-org-band={band.tier}
          data-drop={band.tier === "ceo" ? undefined : dropLook(`band:${band.tier}`)}
          style={{ left: band.x, top: band.y, width: band.width, height: band.height }}
          className={cn(
            "absolute rounded-[var(--orbit-radius-md)] bg-[var(--orbit-inset-bg)] opacity-70",
            dropLook(`band:${band.tier}`) === "ok" && "ring-2 ring-[var(--orbit-accent)]",
            dropLook(`band:${band.tier}`) === "no" && "cursor-not-allowed",
          )}
        >
          <span className="absolute left-3 top-3 text-[length:var(--orbit-text-caption)] font-semibold uppercase tracking-wide text-[var(--orbit-fg-2)]">
            {band.label}
          </span>
        </div>
      ))}
      {groups.map((group) => (
        <div
          key={group.key}
          data-org-group={group.label}
          data-drop={group.kind === "department" ? dropLook(group.key) : undefined}
          style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
          className={cn(
            "absolute rounded-[var(--orbit-radius-md)] border border-dashed border-[var(--orbit-border)]",
            dropLook(group.key) === "ok" && "border-solid border-[var(--orbit-accent)] ring-2 ring-[var(--orbit-accent)]",
            dropLook(group.key) === "no" && "cursor-not-allowed opacity-60",
          )}
        >
          <span className="absolute left-2 top-1.5 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
            {group.label}
          </span>
        </div>
      ))}
      <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0 overflow-visible" width="1" height="1">
        {edges.map((edge) => {
          const from = edge.from === ORG_YOU_ID ? you : positions[edge.from];
          const to = positions[edge.to];
          if (!from || !to) return null;
          const { path, tip, tail } = orgEdgePath(from, to, firstRowY, macDesktop && edge.from === ORG_YOU_ID ? ceoSlot : null);
          return (
            <g key={`${edge.from}-${edge.to}`} data-link={`${edge.from}-${edge.to}`}>
              <path className="orbit-link" d={path} />
              <polygon className="orbit-arrow" points={arrowPoints(tail, tip, ARROW_SIZE)} />
            </g>
          );
        })}
      </svg>
      <span id={HINT_ID} hidden>
        Drag onto a manager, a department, a row or You to change its tier and who it reports to
      </span>
      <div
        data-org-you
        data-drop={dropLook(ORG_YOU_ID)}
        style={cardBox(you)}
        className={cn(
          "absolute flex flex-col justify-center gap-0.5 rounded-[var(--orbit-radius-md)] border-2 border-dashed border-[var(--orbit-accent)] bg-[var(--orbit-inset-bg)] px-2.5 py-2",
          dropLook(ORG_YOU_ID) === "ok" && "border-solid bg-[var(--orbit-card-bg)]",
          dropLook(ORG_YOU_ID) === "no" && "cursor-not-allowed opacity-60",
        )}
      >
        <span className="text-[length:var(--orbit-text-body)] font-semibold">You</span>
        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">Owner</span>
        {roots > 0 ? (
          <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
            {roots} {roots === 1 ? "agent reports" : "agents report"} to you
          </span>
        ) : null}
      </div>
      {ceoSlot ? (
        <div
          data-org-ceo-slot
          data-drop={dropLook(CEO_SLOT_KEY)}
          style={cardBox(ceoSlot)}
          className={cn(
            "absolute flex items-center justify-center rounded-[var(--orbit-radius-md)] border-2 border-dashed border-[var(--orbit-border)] px-3 text-center text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]",
            dropLook(CEO_SLOT_KEY) === "ok" && "border-solid border-[var(--orbit-accent)] ring-2 ring-[var(--orbit-accent)]",
            dropLook(CEO_SLOT_KEY) === "no" && "cursor-not-allowed opacity-60",
          )}
        >
          No CEO yet. Drop an agent here
        </div>
      ) : null}
      {agents.map((agent) => {
        const position = positions[agent.id] ?? { x: 0, y: 0 };
        const tone = agentChip(agent.status, loads?.get(agent.id));
        const total = descendantsOf(agents, agent.id).size;
        const selected = agent.id === selectedId;
        return (
          <button
            key={agent.id}
            type="button"
            data-org-node={agent.id}
            data-overview={overview || undefined}
            aria-label={macDesktop ? [agent.name,agent.role,tone.label,total + (total === 1 ? " report" : " reports")].join(", ") : undefined}
            aria-pressed={selected}
            data-drop={dropLook(agent.id)}
            aria-describedby={HINT_ID}
            onPointerDown={(event) => {
              event.stopPropagation(); // the canvas must not pan for a card gesture
              onPointerDown(event, agent.id);
            }}
            onClick={() => {
              if (!consumeDragClick()) onSelect(agent.id);
            }}
            style={cardBox(position)}
            className={cn(
              "absolute flex cursor-pointer touch-none flex-col justify-between rounded-[var(--orbit-radius-md)] border bg-[var(--orbit-bg)] px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]",
              selected
                ? "border-[var(--orbit-accent)]"
                : "border-[var(--orbit-border)] hover:border-[var(--orbit-border-hover)]",
              drag?.agentId === agent.id && "opacity-40",
              dropLook(agent.id) === "ok" && "border-[var(--orbit-accent)] ring-2 ring-[var(--orbit-accent)]",
              dropLook(agent.id) === "no" && "cursor-not-allowed opacity-60",
            )}
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-[length:var(--orbit-text-body)] font-semibold">{agent.name}</span>
              <span className="truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                {agent.role}
              </span>
            </span>
            <span className={overview ? "sr-only" : "flex items-center justify-between gap-2"}>
              <StatusDot tone={tone.tone} label={tone.label} />
              {total > 0 ? (
                <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
                  {total} {total === 1 ? "report" : "reports"}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
      {drag && dragged
        ? createPortal(
            <div
              aria-hidden="true"
              style={{ left: drag.x + 12, top: drag.y + 12 }}
              className="pointer-events-none fixed z-50 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-accent)] bg-[var(--orbit-bg)] px-2.5 py-1.5 text-[length:var(--orbit-text-body)] font-semibold shadow-[var(--orbit-shadow-sm)]"
            >
              {dragged.name}
            </div>,
            document.body,
          )
        : null}
    </CanvasSurface>
  );
}
