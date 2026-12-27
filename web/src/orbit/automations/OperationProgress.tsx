import { Link } from "@tanstack/react-router";
import type { OperationSummary } from "@orbit/shared/operation";
export function span(ms: number) {
  const s = Math.floor(ms / 1000);
  return s < 60
    ? s + "s"
    : s < 3600
      ? Math.floor(s / 60) + "m " + (s % 60) + "s"
      : Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
}
export function OperationProgress({
  row,
  now,
  small = false,
}: {
  row: OperationSummary;
  now: number;
  small?: boolean;
}) {
  const percent = Math.floor((row.done * 100) / row.total);
  return (
    <div className="min-w-0 space-y-1.5 text-xs tabular-nums">
      <div className="flex items-center justify-between gap-3 font-medium">
        <span className="truncate text-sm">{row.name}</span>
        <span className="shrink-0">
          {row.state} · {percent}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={row.name}
        aria-valuemin={0}
        aria-valuenow={row.done}
        aria-valuemax={row.total}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-[var(--orbit-live)] motion-safe:transition-[width]"
          style={{ width: (row.done * 100) / row.total + "%" }}
        />
      </div>
      <p className="text-muted-foreground">
        {row.done}/{row.total} done · {row.verified} independently verified · {row.active} active ·{" "}
        {row.queued} queued{row.blocked > 0 ? " · " + row.blocked + " blocked" : ""}
        {row.stopped ? " · " + row.stopped + " skipped" : ""}
      </p>
      {!small && (
        <>
          <p>
            {row.working.length ? row.working.join(", ") + " · " : ""}
            {span(row.end ? row.elapsed : Math.max(0, now - row.started))} elapsed
            {!row.end && (row.eta ? " · About " + span(row.eta) + " left" : " · ETA unavailable")}
          </p>
          <p className="text-muted-foreground">
            {row.agents} agents · {row.retries} retries · {row.recovered} recovered ·{" "}
            {row.tokens.toLocaleString()} metered tokens
            {row.unknown ? " · " + row.unknown + " unmetered" : ""}
            {row.cost !== null ? " · ~$" + row.cost.toFixed(3) : ""}
            {row.projectedCost!=null?" · projected ~$"+row.projectedCost.toFixed(3)+" at current pace":""}
          </p>
        </>
      )}
      {row.recommendation && <p className="break-words">{row.recommendation}</p>}
    </div>
  );
}
export function OperationLink({ row }: { row: OperationSummary }) {
  return (
    <Link
      to="/orbit/automations"
      search={{ tab: "workflows" }}
      hash={"batch-" + row.id}
      className="block min-w-0 rounded-lg border border-border/70 p-3 hover:bg-muted/40"
    >
      <OperationProgress row={row} now={row.started} small />
    </Link>
  );
}
