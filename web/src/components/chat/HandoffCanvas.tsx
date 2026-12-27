import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";

type Edge = {
  id: string;
  path: string;
  direction: "right" | "down" | "left" | "up";
  x: number;
  y: number;
  moving: boolean;
  returned: boolean;
  recent: boolean;
};

function connections(canvas: HTMLElement) {
  const frame = canvas.getBoundingClientRect();
  const positions = new Map<string, DOMRect>();
  for (const node of canvas.querySelectorAll<HTMLElement>("[data-node]")) {
    positions.set(node.dataset.node!, node.getBoundingClientRect());
  }
  const edges: Edge[] = [];
  const columns = new Map<Element, boolean>();
  for (const node of canvas.querySelectorAll<HTMLElement>("[data-parent]")) {
    const parent = positions.get(node.dataset.parent!);
    const child = positions.get(node.dataset.node!);
    if (!parent || !child || !child.width) continue;
    const returned = node.dataset.handoff === "return";
    const side = parent.right < child.left && parent.top === child.top;
    const list = node.parentElement?.parentElement;
    if (list && !columns.has(list))
      columns.set(
        list,
        list.children.length > 1 && getComputedStyle(list).gridTemplateColumns.split(" ").length === 1,
      );
    const bus = list && columns.get(list);
    let start: [number, number];
    let end: [number, number];
    let turns: [number, number][] = [];
    let direction: Edge["direction"];
    if (side) {
      const y = Math.round(parent.top - frame.top + Math.min(parent.height, child.height) / 2);
      start = [parent.right - frame.left + 8, y];
      end = [child.left - frame.left - 5, y];
      direction = returned ? "left" : "right";
    } else if (bus && list) {
      const x = list.getBoundingClientRect().left - frame.left + 3;
      start = [parent.left - frame.left + 18, parent.bottom - frame.top + 7];
      end = [child.left - frame.left - 4, child.top - frame.top + 20];
      turns = [
        [start[0], start[1] + 10],
        [x, start[1] + 10],
        [x, end[1]],
      ];
      direction = returned ? "up" : "right";
    } else {
      start = [parent.left - frame.left + parent.width / 2, parent.bottom - frame.top + 8];
      end = [child.left - frame.left + child.width / 2, child.top - frame.top - 5];
      if (Math.abs(start[0] - end[0]) > 1) {
        const y = (start[1] + end[1]) / 2;
        turns = [
          [start[0], y],
          [end[0], y],
        ];
      }
      direction = returned ? "up" : "down";
    }
    const points = [start, ...turns, end];
    if (returned) points.reverse();
    const [x, y] = points.at(-1)!;
    edges.push({
      id: node.dataset.node!,
      path: "M" + points.map((pair) => pair.join(",")).join(" L"),
      x,
      y,
      direction,
      returned,
      moving: node.dataset.handoff === "send",
      recent: node.hasAttribute("data-recent-return"),
    });
  }
  return edges;
}

const angles = { right: 0, down: 90, left: 180, up: -90 };

export function HandoffCanvas({ children }: { children: ReactNode }) {
  const surface = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edge[]>([]);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  useLayoutEffect(() => {
    const root = surface.current;
    if (!root) return;
    let frame = 0;
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = connections(root);
        setEdges((old) =>
          old.length === next.length &&
          old.every((e, i) => {
            const n = next[i]!;
            return (
              e.id === n.id &&
              e.path === n.path &&
              e.direction === n.direction &&
              e.moving === n.moving &&
              e.returned === n.returned &&
              e.recent === n.recent
            );
          })
            ? old
            : next,
        );
      });
    };
    const resize = new ResizeObserver(update);
    const observeNodes = () => {
      resize.disconnect();
      resize.observe(root);
      root.querySelectorAll("[data-node]").forEach((el) => resize.observe(el));
      update();
    };
    const changes = new MutationObserver((records) => {
      if (
        records.some(
          (r) =>
            r.type === "childList" &&
            [...r.addedNodes, ...r.removedNodes].some(
              (n) => n instanceof HTMLElement && (n.matches("[data-node]") || n.querySelector("[data-node]")),
            ),
        )
      )
        observeNodes();
      else if (
        records.some(
          (r) => r.type === "attributes" || (r.type === "childList" && !(r.target instanceof SVGElement)),
        )
      )
        update();
    });
    changes.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-node", "data-parent", "data-handoff", "data-recent-return"],
    });
    observeNodes();
    return () => {
      changes.disconnect();
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div className="handoff-surface" ref={surface}>
      <svg className="handoff-lines" aria-hidden="true">
        {edges.map((edge) => (
          <g key={edge.id + edge.path} data-route={edge.returned ? "back" : edge.moving ? "out" : "idle"}>
            <path d={edge.path} />
            <path
              d="M-8,-7 L0,0 L-8,7"
              transform={`translate(${edge.x},${edge.y}) rotate(${angles[edge.direction]})`}
            />
            {!reduced && (edge.moving || edge.recent) && (
              <path className="handoff-packet" d="M-6,-4 L-2,0 L-6,4 M0,-4 L4,0 L0,4">
                <animateMotion
                  dur="1.65s"
                  path={edge.path}
                  rotate="auto"
                  repeatCount={edge.moving ? "indefinite" : "2"}
                />
                <animate
                  attributeName="opacity"
                  values="0;1;1;0"
                  keyTimes="0;0.18;0.78;1"
                  dur="1.65s"
                  repeatCount={edge.moving ? "indefinite" : "2"}
                />
              </path>
            )}
          </g>
        ))}
      </svg>
      {children}
    </div>
  );
}
