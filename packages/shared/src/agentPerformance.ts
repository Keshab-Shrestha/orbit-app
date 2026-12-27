export type AgentOutcome = {
  family?: string;
  agent: string;
  category: string;
  model: string;
  instance?: string | null;
  requested?: string | null;
  outcome: "completed" | "failed" | "provider";
  verified: boolean;
  accepted: boolean;
  firstPass: boolean;
  intervention: boolean;
  tokens: number | null;
  durationMs: number | null;
  rating: number | null;
  issue: string | null;
};

export function summarizePerformance(rows: readonly AgentOutcome[]) {
  const scored = rows.filter((r) => r.outcome !== "provider");
  const completed = scored.filter((r) => r.outcome === "completed");
  const timed = completed.flatMap((r) => (r.durationMs === null ? [] : [r.durationMs]));
  const usage = rows.flatMap((r) => (r.tokens === null ? [] : [r.tokens]));
  const ratings = scored.flatMap((r) => (r.rating === null ? [] : [r.rating]));
  const issues = new Map<string, number>();
  for (const row of scored) if (row.issue) issues.set(row.issue, (issues.get(row.issue) ?? 0) + 1);
  const repeated = [...issues].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]);
  const mean = (values: number[]) =>
    values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  return {
    total: rows.length,
    scored: scored.length,
    completed: completed.length,
    provider: rows.length - scored.length,
    failed: scored.length - completed.length,
    first: completed.filter((r) => r.firstPass).length,
    verified: completed.filter((r) => r.verified).length,
    accepted: completed.filter((r) => r.accepted).length,
    assisted: scored.filter((r) => r.intervention).length,
    durationMs: mean(timed),
    timed: timed.length,
    tokens: mean(usage),
    metered: usage.length,
    rating: mean(ratings),
    rated: ratings.length,
    repeated,
  };
}

export interface LearningSample {
  task: string;
  root: string;
  project: string;
  agent: string;
  category: string;
  instance: string;
  model: string;
  started: number;
  ended: number;
  approved: boolean;
  failed: boolean;
  first: boolean;
  intervention: boolean;
  verified: boolean;
  rating: number | null;
  issue: string | null;
  recipe: string | null;
  soul: number | null;
  skills: Array<{ id: string; revision: string | null }>;
  duration: number | null;
  tokens: number | null;
}

export interface LearningPattern {
  id: string;
  evidence: string[];
  occurrences: number;
  all: number;
  issue: string;
  guidance: string;
  positive: boolean;
  skills: string[];
}
export interface LearningReview {
  reviewed: number | null;
  rows: LearningSample[];
  patterns: LearningPattern[];
}

export interface WorkResult extends AgentOutcome {
  familySize?: number | undefined;
  cacheWrites?: number | null;
  project: string;
  task: string;
  root: string;
  started: number;
  ended: number;
  retry: boolean;
  corrected: boolean;
  limited: boolean;
  version: string | null;
  automatic: boolean;
  experiment: string | null;
  context: Array<{ id: string; name: string; characters: number | null; reported: boolean }> | null;
  input: number | null;
  cached: number | null;
  cost: number | null;
  eligible: boolean;
  recipe: string | null;
}
export type Preference = {
  project: string;
  category: string;
  agent: string;
  instance: string;
  version: string | null;
  target: string;
  previous: string;
  baseline: number;
  baselineSize: number;
  economyTrial?: boolean | undefined;
  reference: { cost: number | null; tokens: number | null; durationMs: number | null };
  successes: number;
  size: number;
  key: string;
  revision: number;
};
export type RoutingTrial = Preference & {
  issued: number;
  id: string;
  started: number;
  until: number;
  state: "observing" | "retained" | "restored" | "stopped";
  reason: string;
  count: number;
  wins: number;
};
export type MemoryReview = {
  project: string;
  cited: number;
  supplied: number;
  unused: number;
  stale: number;
  conflicts: number;
  superseded: number;
  merged: number;
};
export type IntelligenceReport = {
  now: number;
  results: WorkResult[];
  memory: MemoryReview[] | null;
  proposals: Preference[];
  trial: RoutingTrial | null;
  automatic: boolean;
  providers: Array<{ instance: string; ready: boolean; version: string | null }>;
};
export function grouped<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const values = groups.get(id);
    if (values) values.push(row);
    else groups.set(id, [row]);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}
export function independent(rows: readonly WorkResult[]) {
  return grouped(rows, (r) => JSON.stringify([r.project, r.root])).map(
    (group) => group.find((r) => !cleanResult(r)) ?? group[0]!,
  );
}
export function cleanResult(r: WorkResult) {
  return (
    r.eligible && r.verified && r.accepted && r.firstPass && (r.rating === null || r.rating > 2)
  );
}
