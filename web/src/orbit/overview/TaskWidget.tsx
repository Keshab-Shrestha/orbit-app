import { LayoutGrid } from "lucide-react";
import { useSyncExternalStore, useState, useRef } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useOrbitQuery, type OrbitApi } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { openActivity } from "./activity";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";

const load = (api: OrbitApi) => Promise.all([api.tasks.list(), api.agents.list()]);
export const reports = ["Blocked agents", "Failed assignments"] as const;
type Report = (typeof reports)[number];
const slots = ["Chat details"] as const;
type Slot = (typeof slots)[number];
const key = "orbit.reports.v1";
function read() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function watch(fn: () => void) {
  window.addEventListener("storage", fn);
  window.addEventListener("orbit-reports", fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener("orbit-reports", fn);
  };
}
function parseSlots(value: string | null) {
  try {
    const items: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(items))
      return [
        ...new Set(
          items.filter((v): v is string =>
            slots.some((slot) => reports.some((report) => v === slot + " · " + report)),
          ),
        ),
      ];
  } catch {
    /* discard invalid preferences */
  }
  return [] as string[];
}
function useSlots() {
  return parseSlots(useSyncExternalStore(watch, read, () => null));
}
export function ReportManager() {
  const active = useSlots();
  const [message, set] = useState("");
  const [open, setOpen] = useState(false);
  function update(id: string, enable: boolean) {
    if (JSON.stringify(active) !== JSON.stringify(parseSlots(read())))
      return "Review the latest widget settings.";
    const next = enable ? [...new Set([...active, id])] : active.filter((x) => x !== id);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      window.dispatchEvent(new Event("orbit-reports"));
    } catch {
      return "Could not save widget settings.";
    }
    const result = id + " " + (enable ? "enabled" : "removed") + " on this device.";
    set(result);
    return result;
  }
  useVoiceActions([
    {
      phrases: ["manage widgets"],
      run: () => {
        setOpen(true);
        return active.join(", ") || "No additional widgets enabled.";
      },
    },
    ...slots.flatMap((slot) =>
      reports.map((report) => {
        const id = slot + " · " + report,
          enable = !active.includes(id);
        return {
          phrases: [(enable ? "enable " : "remove ") + report + " in " + slot],
          run: () => update(id, enable),
        };
      }),
    ),
  ]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className="bt-action">
        <LayoutGrid aria-hidden size={14} />
        Widgets{active.length > 0 ? " · " + active.length : ""}
      </PopoverTrigger>
      <PopoverPopup align="end" className="orbit-solid-popover w-[30rem] max-w-[calc(100vw-2rem)] text-xs">
      <p className="pb-2 text-muted-foreground">
        Version 1 · Read existing primary machine task and agent summaries. Applies to all projects
        on this device. Manage Home separately in Studio.
      </p>
      {slots.map((slot) => (
        <div key={slot} className="flex flex-wrap items-center gap-2 py-1">
          <strong>{slot}</strong>
          {reports.map((report) => {
            const id = slot + " · " + report,
              on = active.includes(id);
            return (
              <Button
                key={id}
                size="xs"
                variant={on ? "default" : "outline"}
                aria-pressed={on}
                aria-label={id}
                onClick={() => set(update(id, !on))}
              >
                {report} {on ? "✓" : "+"}
              </Button>
            );
          })}
        </div>
      ))}
      <p role="status">{message}</p>
      </PopoverPopup>
    </Popover>
  );
}
export function ReportSlot({ slot, machine }: { slot: Slot; machine: string | null }) {
  const active = useSlots(),
    primary = usePrimaryEnvironmentId();
  if (!primary || machine !== primary) return null;
  return (
    <>
      {reports
        .filter((report) => active.includes(slot + " · " + report))
        .map((report) => (
          <TaskWidget key={report} report={report} slot={slot} />
        ))}
    </>
  );
}
export function TaskWidget({
  report,
  slot = "Home",
  preview = false,
}: {
  report: Report;
  slot?: Slot | "Home";
  preview?: boolean;
}) {
  const machine = usePrimaryEnvironmentId();
  const query = useOrbitQuery(["tasks", "agents"], load);
  const [tasks, agents] = query.status === "ready" ? query.data : [[], []];
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const rows = tasks
    .filter((t) =>
      report === "Blocked agents"
        ? t.state === "needs-you" || t.state === "held"
        : t.state === "failed",
    )
    .map((t) => ({
      id: t.id,
      label:
        (t.agentId ? (names.get(t.agentId) ?? "Agent") : "Unassigned") +
        " · " +
        t.title +
        " · " +
        t.state,
    }));
  const status =
    query.status !== "ready"
      ? query.status === "loading"
        ? "Loading assignments…"
        : "Assignments unavailable."
      : !rows.length
        ? "No matching assignments."
        : "";
  const summary =
    report +
    ". " +
    (status ||
      rows
        .slice(0, 5)
        .map((r, i) => i + 1 + ". " + r.label)
        .join(". "));
  const order = useRef("");
  const revision = JSON.stringify([machine, rows]);
  function inspect(id: string) {
    openActivity("task:" + id, machine);
    return "Opening the assignment in Diagnostics.";
  }
  useVoiceActions(
    preview
      ? []
      : [
          {
            phrases: ["read " + report, "read " + slot + " " + report],
            run: () => {
              order.current = revision;
              return summary;
            },
          },
          ...rows.slice(0, 5).map((r, i) => ({
            phrases: ["open " + report + " " + (i + 1)],
            run: () =>
              order.current === revision ? inspect(r.id) : "Read " + report + " again first.",
          })),
        ],
  );
  return (
    <section className="rounded-(--surface-radius) border bg-muted/20 p-3 text-xs" aria-label={report}>
      <h3 className="font-semibold">
        {report}
        {query.status === "ready" ? " · " + rows.length : ""}
      </h3>
      <p className="text-muted-foreground">
        Primary machine · All projects {rows.length > 5 ? "· First five" : ""}
      </p>
      {status ||
        rows.slice(0, 5).map((row) => (
          <button
            type="button"
            key={row.id}
            disabled={preview}
            onClick={() => inspect(row.id)}
            className="block w-full truncate border-t py-2 text-left enabled:hover:underline"
          >
            {row.label}
          </button>
        ))}
    </section>
  );
}
