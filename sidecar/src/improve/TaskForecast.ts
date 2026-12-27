import { cleanResult, grouped, type WorkResult } from "@orbit/shared/agentPerformance";

function sum(rows: WorkResult[], key: "tokens" | "cost" | "cached" | "cacheWrites" | "input") {
  let n = 0;
  for (const row of rows) {
    const value = row[key];
    if (value == null || !Number.isFinite(value) || value < 0) return null;
    n += value;
  }
  return n;
}

export function wholeTasks(rows: readonly WorkResult[]): WorkResult[] {
  const tasks: WorkResult[] = [];
  for (const group of grouped(rows, (row) => JSON.stringify([row.project, row.root]))) {
    const root = group.find((r) => r.task === r.root);
    if (!root) continue;
    const complete =
      (root.familySize ?? 1) === group.length && group.every((r) => r.ended >= r.started);
    const start = Math.min(...group.map((r) => r.started)),
      end = Math.max(...group.map((r) => r.ended));
    tasks.push({
      ...root,
      started: start,
      ended: end,
      durationMs: end - start,
      tokens: complete ? sum(group, "tokens") : null,
      cost: complete ? sum(group, "cost") : null,
      cached: complete ? sum(group, "cached") : null,
      cacheWrites: complete ? sum(group, "cacheWrites") : null,
      input: complete ? sum(group, "input") : null,
      verified:
        complete && group.every((r) => r.accepted && r.verified && r.outcome === "completed"),
      firstPass: group.every((r) => r.firstPass),
      corrected: group.some((r) => r.corrected),
      retry: group.some((r) => r.retry),
      limited: group.some((r) => r.limited),
    });
  }
  return tasks.sort((a, b) => b.ended - a.ended);
}

export function forecast(rows: WorkResult[]) {
  const matched = rows.slice(0, 20);
  const n = matched.length;
  if (n < 3) return null;
  const tokens = sum(matched, "tokens"),
    cost = sum(matched, "cost");
  const verified = matched.filter(
    (r) => r.verified && r.accepted && (r.rating === null || r.rating > 2),
  ).length;
  const first = matched.filter(cleanResult).length;
  return {
    n,
    verified,
    first,
    tokens: tokens === null ? null : Math.ceil(tokens / n),
    cost: cost === null ? null : cost / n,
    perSuccess: cost === null || !verified ? null : cost / verified,
  };
}

export function prediction(rows: WorkResult[]) {
  const estimate = forecast(rows);
  if (!estimate || estimate.tokens === null) return "";
  return (
    " · Whole task ≈ " +
    estimate.tokens +
    " tokens" +
    (estimate.cost === null ? "" : " · $" + estimate.cost.toFixed(3)) +
    " · " +
    estimate.verified +
    "/" +
    estimate.n +
    " verified"
  );
}

export function cheaper(a: WorkResult[], b: WorkResult[]) {
  const x = forecast(a),
    y = forecast(b);
  return (
    !!x &&
    !!y &&
    x.n >= 4 &&
    y.n >= 4 &&
    x.perSuccess !== null &&
    y.perSuccess !== null &&
    x.verified >= 3 &&
    y.verified >= 3 &&
    x.verified / x.n >= y.verified / y.n &&
    x.first / x.n >= y.first / y.n &&
    x.perSuccess < y.perSuccess * 0.9
  );
}
