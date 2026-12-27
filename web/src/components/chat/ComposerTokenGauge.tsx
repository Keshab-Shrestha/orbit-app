import { Gauge } from "lucide-react";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ThreadDetailsUsage, type ThreadDetailsUsageInput } from "./ThreadDetailsUsage";

export function ComposerTokenGauge({ contextWindow: usage, ...provider }: ThreadDetailsUsageInput) {
  const left = usage?.remainingTokens ?? null;
  const max = usage?.maxTokens ?? null;
  const percent =
    left !== null && max !== null && max > 0
      ? Math.min(100, Math.max(0, (left / max) * 100))
      : null;
  const label =
    left !== null
      ? `${formatContextWindowTokens(left)} left`
      : usage
        ? `${formatContextWindowTokens(usage.usedTokens)} used`
        : "Tokens";
  const summary = usage
    ? `${usage.usedTokens.toLocaleString()} tokens used${left === null ? " · Capacity unknown" : ` · ${left.toLocaleString()} left`}`
    : "Waiting for the provider to report token usage";
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={`Token usage, chat context. ${summary}`}
        title={`Chat context · ${summary}`}
        className="me-1 flex h-7 min-w-6 items-center gap-1.5 rounded-full px-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        {percent === null ? (
          <Gauge aria-hidden className="size-4 shrink-0" />
        ) : (
          <svg
            aria-hidden
            viewBox="0 0 20 20"
            className="size-4 shrink-0 -rotate-90"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          >
            <circle cx="10" cy="10" r="8" opacity=".2" />
            <circle
              cx="10"
              cy="10"
              r="8"
              pathLength="100"
              strokeDasharray={`${percent} 100`}
              className={
                percent <= 10
                  ? "text-destructive"
                  : percent <= 20
                    ? "text-amber-500"
                    : "text-primary"
              }
            />
          </svg>
        )}
        <span className="truncate">{label}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" width="md" padding="compact" aria-label="Token usage">
        <div className="space-y-1 p-1 text-xs tabular-nums">
          <div className="flex justify-between font-medium">
            Chat context
            {percent !== null && <span>{Math.floor(percent)}% left</span>}
          </div>
          <p className="text-muted-foreground">{summary}</p>
          {max !== null && max > 0 && (
            <p className="text-muted-foreground">Context limit {max.toLocaleString()} tokens</p>
          )}
          {usage?.autoCompactThreshold != null && usage.autoCompactThreshold > 0 && (
            <p className="text-muted-foreground">
              Auto-compact at {usage.autoCompactThreshold.toLocaleString()} tokens
            </p>
          )}
        </div>
        <div className="mt-2 border-t pt-2 text-xs has-[section]:[&>p:last-child]:hidden">
          <p className="px-1 font-medium">Account limits remaining</p>
          <ThreadDetailsUsage {...provider} />
          <p className="p-1 text-muted-foreground">
            No account limits reported.
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
