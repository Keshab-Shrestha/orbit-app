import { Activity, BellDot, Bot, CheckCheck, Clock3, Coins, Workflow } from "lucide-react";
import { Link } from "@tanstack/react-router";

import type { DashboardStats } from "../api";
import { cn } from "../../lib/utils";
import { Card } from "../ui";
import { formatPercent, formatTokens } from "./format";

/** The words of the tile that stands for token use when the observer does not run (ADR-028, ADR-030). */
export const USAGE_NOT_CONNECTED = "Usage: not connected yet";
/** The words when the observer runs and no turn is kept yet. */
export const USAGE_NONE_YET = "No usage recorded yet";
/** Shown beside numbers that are simulated (the mock). */
export const USAGE_PREVIEW = "Simulated numbers (preview)";

interface Stat {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
  /** A tile that has no number: the value is a plain statement, shown quiet. */
  readonly muted?: boolean;
  readonly tone?: "warn" | "live";
  /** A token-use tile: its label links to the Usage page. */
  readonly usage?: true;
}

/**
 * The tiles. Every number is a count that Orbit really has. Without the observer, one quiet tile says so. With the
 * observer and no turn yet, one quiet tile says that. Tokens only: no cost is shown (no price table). The big number is
 * new tokens (fresh input plus output). Cached input is a quiet note beside it, never added in (ADR-032).
 */
export function statsOf(stats: DashboardStats): ReadonlyArray<Stat> {
  const on = stats.automations.workflowsOn + stats.automations.routinesActive;
  const base: ReadonlyArray<Stat> = [
    {
      label: "Needs you",
      value: String(stats.needsYou),
      ...(stats.needsYou > 0 ? { tone: "warn" as const } : {}),
    },
    {
      label: "Running",
      value: String(stats.tasks.running),
      ...(stats.tasks.running > 0 ? { tone: "live" as const } : {}),
    },
    { label: "Queued", value: String(stats.tasks.queued) },
    { label: "Done, 24 h", value: String(stats.tasks.doneToday) },
    { label: "Agents", value: String(stats.agents) },
    {
      label: "Automations on",
      value: String(on),
      note: `${stats.automations.workflows} flows, ${stats.automations.routines} routines`,
    },
  ];
  const usage = stats.usage;
  if (usage === null) {
    return [
      ...base,
      {
        label: "Usage",
        value: "Not connected yet",
        note: "Orbit cannot count tokens now",
        muted: true,
        usage: true,
      },
    ];
  }
  if (!usage.recorded) {
    return [
      ...base,
      {
        label: "Usage",
        value: USAGE_NONE_YET,
        note: "Counts start with the next turn",
        muted: true,
        usage: true,
      },
    ];
  }
  return [
    ...base,
    {
      label: "New tokens today",
      value: formatTokens(usage.newTokensToday),
      note: `${formatTokens(usage.cachedTokensToday)} cached${usage.preview ? " · simulated" : ""}`,
      usage: true,
    },
    {
      label: "New tokens, 7 days",
      value: formatTokens(usage.newTokensWeek),
      note: `${formatTokens(usage.cachedTokensWeek)} cached`,
      usage: true,
    },
    {
      label: "Cache hits",
      value: usage.cacheHitRate === null ? "None yet" : formatPercent(usage.cacheHitRate),
      note: "of input",
      usage: true,
    },
  ];
}

const metricIcons = [BellDot, Activity, Clock3, CheckCheck, Bot, Workflow];

/** Numbers in a responsive bento row. */
export function StatStrip({
  stats,
  onReview,
}: {
  readonly stats: DashboardStats;
  onReview?: () => void;
}) {
  const items = statsOf(stats);
  const hasRecordedUsage = Boolean(stats.usage?.recorded);

  return (
    <dl
      aria-label="Numbers now"
      className={cn(
        "grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6",
        !hasRecordedUsage && "xl:grid-cols-7",
      )}
      data-testid="stat-strip"
    >
      {items.map((stat, index) => {
        const Icon = metricIcons[index] ?? Coins;
        return (
          <Card
            key={stat.label}
            className={cn(
              "relative flex flex-col justify-between gap-2 px-3 py-2.5 sm:px-3 sm:py-3",
              stat.muted && "col-span-full xl:col-span-1",
              hasRecordedUsage && index >= 6 && "lg:col-span-2",
              hasRecordedUsage && index === items.length - 1 && "max-sm:col-span-2",
            )}
            {...(stat.muted
              ? { title: stat.value === USAGE_NONE_YET ? USAGE_NONE_YET : USAGE_NOT_CONNECTED }
              : {})}
          >
            <dt className="flex items-center gap-1.5 text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">
              <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {stat.tone === "warn" ? (
                <span
                  aria-hidden="true"
                  className="size-1.5 shrink-0 rounded-full bg-[var(--orbit-warn)]"
                />
              ) : stat.tone === "live" ? (
                <span
                  aria-hidden="true"
                  className="orbit-live-dot size-1.5 shrink-0 rounded-full bg-[var(--orbit-live)]"
                />
              ) : null}
              {index === 0 && onReview ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={onReview}
                  className="cursor-pointer after:absolute after:inset-0 hover:underline"
                >
                  {stat.label}
                </button>
              ) : stat.usage ? (
                <Link to="/usage" className="truncate underline-offset-4 hover:underline">
                  {stat.label}
                </Link>
              ) : (
                <span className="truncate">{stat.label}</span>
              )}
            </dt>
            <dd
              className={
                stat.muted
                  ? "text-[length:var(--orbit-text-body)] leading-snug font-medium text-[var(--orbit-fg-2)]"
                  : "text-[length:var(--orbit-text-metric)] leading-tight font-semibold tracking-[-0.025em] tabular-nums text-[var(--orbit-fg)]"
              }
            >
              {stat.value}
            </dd>
            {stat.note ? (
              <dd className="truncate text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)]">
                {stat.note}
              </dd>
            ) : null}
          </Card>
        );
      })}
    </dl>
  );
}
