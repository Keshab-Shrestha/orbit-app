import type { UsageStats } from "../api";
import { formatDayShort, formatPercent, formatTokens } from "./format";
import type { TrendPoint } from "./TrendChart";

export type TrendId = "tokens" | "cached" | "cache" | "runs";

export const TRENDS = [
  { id: "tokens", label: "New tokens" },
  { id: "cached", label: "Cached" },
  { id: "cache", label: "Cache reuse" },
  { id: "runs", label: "Turns" },
] as const;

export const TREND_TEXT: Record<TrendId, { title: string; note: string }> = {
  tokens: { title: "New tokens per day", note: "Fresh input and output, 7 days. Cached input is not in it." },
  cached: { title: "Cached tokens per day", note: "Input read from cache, 7 days" },
  cache: { title: "Cache reuse per day", note: "Share of input read from cache, 7 days" },
  runs: { title: "Turns per day", note: "Provider turns that ended, 7 days" },
};

/** The series and number format of one trend. */
export function trendOf(usage: UsageStats, id: TrendId) {
  const input = (day: UsageStats["days"][number]) => day.freshInputTokens + day.cachedInputTokens;
  const value = (day: UsageStats["days"][number]) => {
    if (id === "tokens") return day.freshInputTokens + day.outputTokens;
    if (id === "cached") return day.cachedInputTokens;
    if (id === "runs") return day.runs;
    return input(day) > 0 ? day.cachedInputTokens / input(day) : 0;
  };
  const points: TrendPoint[] = usage.days.map((day) => ({ label: formatDayShort(day.day), value: value(day) }));
  const format = id === "tokens" || id === "cached" ? formatTokens : id === "runs" ? String : formatPercent;
  return { points, format };
}
