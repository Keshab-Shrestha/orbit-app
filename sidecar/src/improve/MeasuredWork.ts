import type { AgentOutcome, WorkResult } from "@orbit/shared/agentPerformance";
import { priceUsage, type RateTable } from "../usage/usagePricing.ts";
import { runContext } from "./RunVersions.ts";

type Usage = {
  reported?: number | null;
  other?: { inputTokens: number; outputTokens: number } | null;
  model: string | null;
  input: number;
  output: number;
  read: number;
  write: number;
};
export type Measurements = {
  rows: WorkResult[];
  prices?: { rates: RateTable; overrides: RateTable } | undefined;
};
function metering(raw: string | null, prices: Measurements["prices"]) {
  const unknown = { input: null, cached: null, cacheWrites: null, cost: null };
  if (!raw) return unknown;
  const turns = JSON.parse(raw) as Usage[];
  if (!turns.length) return unknown;
  let input = 0,
    cached = 0,
    cacheWrites = 0,
    cost: number | null = 0;
  for (const t of turns) {
    const uncached = t.input - t.read - t.write;
    if (
      uncached < 0 ||
      ![t.read, t.write, t.input, t.output].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      return unknown;
    input += t.input;
    cached += t.read;
    cacheWrites += t.write;
    if (
      t.reported != null &&
      Number.isFinite(t.reported) &&
      t.reported >= 0 &&
      !(t.model && prices?.overrides.has(t.model.trim()))
    ) {
      if (cost !== null) cost += t.reported;
      continue;
    }
    if (t.other && (t.other.inputTokens || t.other.outputTokens)) cost = null;
    if (!t.model || !prices || cost === null) {
      cost = null;
      continue;
    }
    const value = priceUsage(
      prices.rates,
      {
        model: t.model,
        speed: "standard",
        reportedCostUsd: null,
        totals: {
          cachedInputTokens: t.read,
          cacheCreationTokens: t.write,
          uncachedInputTokens: uncached,
          outputTokens: t.output,
          reasoningTokens: 0,
        },
      },
      prices.overrides,
    );
    cost = value.costSource === "unpriced" ? null : cost + value.costUsd;
  }
  return { input, cached, cacheWrites, cost };
}

export function measuredWork(
  data: Measurements,
  outcome: AgentOutcome,
  row: {
    project_id: string;
    task_id: string;
    started_at: string;
    completed_at: string;
    problem: string | null;
    retries: number;
    revised: number;
    skill_context: string | null;
    hasRevision: number;
    usage_detail: string | null;
    footer: string | null;
    limited: number;
  },
  root: string,
  familySize?: number,
) {
  const context = runContext(row.skill_context);
  const route = context?.route;
  const reported = new Set(
    (
      row.footer
        ?.trim()
        .split("\n")
        .pop()
        ?.replace(/[*`]/g, "")
        .match(/^Skills applied:\s*(.+)$/i)?.[1] ?? ""
    )
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const work: WorkResult = {
    ...outcome,
    familySize,
    project: row.project_id,
    task: row.task_id,
    root,
    started: Date.parse(row.started_at),
    ended: Date.parse(row.completed_at),
    corrected: !!row.revised,
    retry: !!row.retries,
    limited: !!row.limited || /^(usage_limit|rate_limit|quota_exceeded)$/.test(row.problem ?? ""),
    automatic:
      !!route &&
      !route.reason.startsWith("No eligible approved alternative") &&
      route.instance === outcome.instance &&
      route.model === outcome.requested,
    category: route?.category ?? outcome.category,
    version: context?.providerVersion ?? route?.version ?? null,
    experiment: route?.experiment ?? null,
    context:
      context && !row.hasRevision
        ? context.included.map((s) => ({
            id: s.id,
            name: s.name,
            characters: s.characters ?? null,
            reported: reported.has(s.name.toLowerCase()),
          }))
        : null,
    ...metering(row.usage_detail, data.prices),
    eligible: false,
    recipe: null,
  };
  if (Number.isFinite(work.started) && Number.isFinite(work.ended) && work.ended >= work.started)
    data.rows.push(work);
  return work;
}
