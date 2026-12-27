import { useLayoutEffect, useRef, useState } from "react";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { useVoiceActions } from "../../orbit/voice/voiceActions";

// Keep input order within each frontier. A missing edge is never evidence of independence.
export function layers(rows: readonly TeamAssignment[]) {
  const seen = new Set<string>();
  const levels: TeamAssignment[][] = [];
  if (new Set(rows.map((r) => r.id)).size !== rows.length || rows.some((r) => !r.prerequisiteIds))
    return null;
  while (seen.size < rows.length) {
    const next = rows.filter(
      (r) => !seen.has(r.id) && r.prerequisiteIds!.every((id) => seen.has(id)),
    );
    if (!next.length) return null;
    levels.push(next);
    for (const row of next) seen.add(row.id);
  }
  return levels;
}

export function MacPlan({
  rows,
  selected,
  select,
  expanded,
  expand,
  list,
}: {
  rows: readonly TeamAssignment[];
  selected: string | null;
  select: (id: string) => void;
  expanded: boolean;
  expand: (v: boolean) => void;
  list: () => void;
}) {
  const levels = layers(rows);
  const [columns, setColumns] = useState(1);
  const [fold, setFold] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const done = rows.filter((r) => r.status === "Result returned").length;
  const visible = levels
    ?.map((group) =>
      group.filter((r) => !fold || r.id === selected || r.status !== "Result returned"),
    )
    .flatMap((g) =>
      Array.from({ length: Math.ceil(g.length / columns) }, (_, i) =>
        g.slice(i * columns, (i + 1) * columns),
      ),
    );
  const structure = JSON.stringify(
    visible?.map((group) => group.map((r) => [r.id, r.prerequisiteIds])),
  );
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const nodes = Array.from(el.querySelectorAll<HTMLButtonElement>("[data-step]"));
    const byId = new Map(nodes.map((n) => [n.dataset.step, n]));
    function draw() {
      setColumns(Math.max(1, Math.floor((el!.clientWidth - 16) / 122)));
      const lines: string[] = [];
      for (const n of nodes)
        for (const id of JSON.parse(n.dataset.parents!) as string[]) {
          const p = byId.get(id);
          if (!p) continue;
          const x = p.offsetLeft + p.offsetWidth / 2,
            y = p.offsetTop + p.offsetHeight;
          const u = n.offsetLeft + n.offsetWidth / 2,
            v = n.offsetTop;
          const mid = (y + v) / 2;
          const adjacent = p.parentElement?.nextElementSibling === n.parentElement;
          const lane = u < el!.clientWidth / 2 ? 4 : el!.clientWidth - 4;
          lines.push(
            "M" +
              x +
              " " +
              y +
              (adjacent ? " V" + mid + " H" + u : " v10 H" + lane + " V" + (v - 10) + " H" + u) +
              " V" +
              (v - 2) +
              " m-3 -4 l3 4 3 -4",
          );
        }
      setPaths(lines);
    }
    const observer = new ResizeObserver(draw);
    observer.observe(el);
    nodes.forEach((n) => observer.observe(n));
    draw();
    return () => observer.disconnect();
  }, [structure]);
  const pick = (r: TeamAssignment) => {
    select(r.id);
    expand(false);
    return [r.title, r.name, r.status, r.queueNote].filter(Boolean).join(". ");
  };
  useVoiceActions([
    {
      phrases: ["expand the graph", "expand the plan"],
      run: () => {
        expand(true);
        return "Expanded plan";
      },
    },
    {
      phrases: ["fit the graph", "fit graph"],
      run: () => {
        expand(false);
        setFold(false);
        root.current?.parentElement?.scrollTo(0, 0);
        return "Plan fitted to panel width";
      },
    },
    {
      phrases: ["collapse completed steps", "hide completed steps"],
      run: () => {
        setFold(true);
        return done + " returned results. Selected step stays visible.";
      },
    },
    {
      phrases: ["show all steps"],
      run: () => {
        setFold(false);
        return "All steps";
      },
    },
    ...rows.map((r, i) => ({
      phrases: ["read step " + (i + 1), "show step " + (i + 1)],
      run: () => pick(r),
    })),
  ]);
  if (!visible)
    return (
      <div className="p-2 text-xs">
        Dependency links are incomplete.{" "}
        <button className="underline" onClick={list}>
          Show assignments
        </button>
      </div>
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-1 pb-2 text-xs text-muted-foreground">
        <span className="mr-auto">
          {done} of {rows.length} returned
        </span>
        {done > 0 && (
          <button onClick={() => setFold(!fold)}>{fold ? "Show all" : "Hide completed"}</button>
        )}
        <button onClick={() => expand(!expanded)}>{expanded ? "Restore" : "Expand"}</button>
        <button
          onClick={() => {
            expand(false);
            setFold(false);
            root.current?.parentElement?.scrollTo(0, 0);
          }}
        >
          Fit
        </button>
      </div>
      <div ref={root} className="relative grid gap-7 px-3 py-1">
        <svg
          className="pointer-events-none absolute inset-0 size-full text-muted-foreground/60"
          aria-hidden="true"
        >
          {paths.map((d, i) => (
            <path key={i} d={d} stroke="currentColor" fill="none" />
          ))}
        </svg>
        {visible.map((group) => (
          <div key={group[0]!.id} className="flex justify-center gap-2">
            {group.map((row) => (
              <button
                key={row.id}
                type="button"
                data-step={row.id}
                data-parents={JSON.stringify(row.prerequisiteIds)}
                aria-pressed={selected === row.id}
                onClick={() => pick(row)}
                className="z-10 grid min-w-0 flex-1 basis-28 gap-1 rounded-lg border border-l-2 bg-background p-2 text-left text-xs hover:bg-muted aria-pressed:ring-1 aria-pressed:ring-primary"
                style={{
                  maxWidth: 190,
                  borderLeftColor: row.needsHelp
                    ? "#d99027"
                    : row.active
                      ? "#9478e9"
                      : row.status === "Result returned"
                        ? "#40ae89"
                        : "var(--border)",
                }}
              >
                <strong className="line-clamp-2 break-words text-[13px] font-medium">
                  {rows.indexOf(row) + 1}. {row.title}
                </strong>
                <span className="truncate text-muted-foreground">{row.name}</span>
                <span>{row.queueNote ?? row.status}</span>
                {row.updatedAt && (
                  <time className="text-muted-foreground" dateTime={row.updatedAt}>
                    Updated{" "}
                    {new Date(row.updatedAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                )}
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
