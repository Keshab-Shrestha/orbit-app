// Home usage from the Usage page's summary (ADR-101). The Usage page reads `usage.readSummary` on the sidecar. Home reads
// the same summary and shows it in the shape of the Home card, so the two never differ. Tokens only: no cost is shown.

import { USAGE_CONTRACT_VERSION, type UsageBucket, type UsageProviderKind } from "@orbit/contracts";
import { mergeUsage, type EnvironmentUsage } from "@orbit/shared/usageMerge";

import type { UsageStats } from "../api";
import type { HomeData } from "../pages/Dashboard";

/** The part of an environment's usage status that the card needs. `summary` is `null` until the sidecar answers. */
export interface HomeUsageSource {
  readonly environmentId: EnvironmentUsage["environmentId"];
  readonly label: string;
  readonly summary: EnvironmentUsage["summary"] | null;
}

const WEEK_DAYS = 7;
const DAY_MS = 86_400_000;

/** The calendar days from `sinceDay` to `untilDay`, oldest first, at most the last `WEEK_DAYS`. */
export function weekDays(sinceDay: string, untilDay: string): string[] {
  const days: string[] = [];
  const end = Date.parse(`${untilDay}T00:00:00Z`);
  const start = Date.parse(`${sinceDay}T00:00:00Z`);
  if (Number.isNaN(end) || Number.isNaN(start)) return days;
  for (let t = Math.max(start, end - (WEEK_DAYS - 1) * DAY_MS); t <= end; t += DAY_MS) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

function totalsOf(
  sources: readonly EnvironmentUsage[],
  keep: (bucket: UsageBucket) => boolean,
) {
  const merged = mergeUsage(
    sources.map((source) => ({ ...source, summary: { ...source.summary, buckets: source.summary.buckets.filter(keep) } })),
    USAGE_CONTRACT_VERSION,
  );
  return {
    // Fresh input matches the REST card: input that was not read from cache. Cache writes stay inside it.
    fresh: merged.uncachedInputTokens + merged.cacheCreationTokens,
    cached: merged.cachedInputTokens,
    output: merged.outputTokens,
    runs: merged.records,
  };
}

/**
 * The card numbers from the summaries the sidecar answered. `null` when no environment answered yet: the caller then
 * keeps the numbers it has. An answer with no use gives `recorded: false`, so the card says "No usage recorded yet".
 */
export function homeUsageOf(
  environments: readonly HomeUsageSource[],
  hiddenProviders: ReadonlySet<UsageProviderKind> = new Set(),
): UsageStats | null {
  const answered = environments.flatMap(({ environmentId, label, summary }) =>
    summary === null ? [] : [{ environmentId, label, summary }],
  );
  if (answered.length === 0) return null;
  const until = answered.map((entry) => entry.summary.untilDay).reduce((a, b) => (a > b ? a : b));
  const since = answered.map((entry) => entry.summary.sinceDay).reduce((a, b) => (a < b ? a : b));
  const shown = (bucket: UsageBucket) => !hiddenProviders.has(bucket.provider);
  const days = weekDays(since, until).map((day) => ({
    day,
    ...totalsOf(answered, (bucket) => shown(bucket) && bucket.day === day),
  }));
  const sum = (pick: (day: (typeof days)[number]) => number) => days.reduce((total, day) => total + pick(day), 0);
  const today = days.at(-1);
  const input = sum((d) => d.fresh) + sum((d) => d.cached);
  return {
    newTokensToday: today ? today.fresh + today.output : 0,
    cachedTokensToday: today?.cached ?? 0,
    newTokensWeek: sum((d) => d.fresh) + sum((d) => d.output),
    cachedTokensWeek: sum((d) => d.cached),
    cacheHitRate: input > 0 ? sum((d) => d.cached) / input : null,
    days: days.map((d) => ({
      day: d.day,
      freshInputTokens: d.fresh,
      cachedInputTokens: d.cached,
      outputTokens: d.output,
      runs: d.runs,
    })),
    tokenMix: [
      { label: "Fresh input", tokens: sum((d) => d.fresh) },
      { label: "Cached input", tokens: sum((d) => d.cached) },
      { label: "Output", tokens: sum((d) => d.output) },
    ],
    recorded: sum((d) => d.runs) > 0,
    preview: false,
  };
}

/** The Home data with the usage of the Usage page. Without an answer, the data stays as it is. */
export function withHomeUsage(data: HomeData, usage: UsageStats | null): HomeData {
  return usage === null ? data : { ...data, stats: { ...data.stats, usage } };
}
