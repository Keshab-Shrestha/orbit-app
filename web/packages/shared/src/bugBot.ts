export type BotConfig = {
  name: string;
  project: string;
  worker: string;
  reviewer: string;
  check: string;
  extra: string;
  label: string;
};
export type BugBot = BotConfig & {
  id: string;
  root: string;
  repo: string;
  base: string;
  paused: boolean;
  automatic: boolean;
  scanned: number;
  notice: string;
  version: number;
};
export type BotStep = "reproduce" | "fix" | "review";
export type BotAttempt = {
  id: string;
  step: BotStep;
  agent: string;
  thread?: string;
  started: number;
  ended?: number;
  sha?: string;
  answer?: string;
  checks?: { command: string; exit: number | null; result: string; output: string }[];
  problem?: string;
};
export type BotIssue = {
  number: number;
  title: string;
  body: string;
  link: string;
  owner: string;
};
export type BugCase = {
  id: string;
  bot: string;
  key: string;
  issue: BotIssue;
  expectation: string;
  created: number;
  updated: number;
  version: number;
  status:
    | "intake"
    | "queued"
    | "running"
    | "reproduced"
    | "blocked"
    | "ready"
    | "publishing"
    | "watching"
    | "closed";
  next: BotStep;
  note: string;
  attempts: BotAttempt[];
  base?: string;
  head?: string;
  reviewed?: string;
  reviewedAt?: number;
  branch?: string;
  path?: string;
  pr?: {
    url: string;
    number: number;
    head: string;
    state: string;
    checks: string;
    checked: number;
  };
  interventions: number;
  regression: boolean;
};
export type BotSnapshot = {
  bots: BugBot[];
  cases: BugCase[];
  projects: { id: string; name: string }[];
  agents: { id: string; name: string; review: boolean }[];
};
export function botStats(rows: BugCase[]) {
  const started = rows.filter((r) => r.attempts.length);
  const times = started
    .flatMap((r) => (r.reviewedAt ? [r.reviewedAt - r.created] : []))
    .sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  return {
    attempted: started.length,
    reviewed: times.length,
    median: times.length ? (times[mid]! + times[Math.floor((times.length - 1) / 2)]!) / 2 : null,
    interventions: rows.reduce((n, r) => n + r.interventions, 0),
    unreproduced: started.filter((r) => r.attempts.some((a) => a.step === "reproduce" && a.problem))
      .length,
    regressions: started.filter((r) => r.regression).length,
  };
}
