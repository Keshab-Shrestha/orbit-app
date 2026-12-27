import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createOverrideRateTable,
  parseRateTable,
  priceUsage,
} from "../sidecar/src/usage/usagePricing.ts";

const dir = join(
  process.argv[2] ?? process.env.ORBIT_HOME ?? join(homedir(), ".orbit"),
  "userdata",
);
function load(name) {
  try {
    return JSON.parse(readFileSync(join(dir, name), "utf8"));
  } catch {
    return {};
  }
}
const rates = parseRateTable(load("usage-model-rates.json").document ?? {});
const settings = load("settings.json");
const overrides = createOverrideRateTable(settings.usagePriceOverrides ?? {});
const valid = (n) => Number.isFinite(n) && n >= 0;
const sum = (values) => (values.every(valid) ? values.reduce((a, b) => a + b, 0) : null);
const usd = (n) => (valid(n) ? Number(n.toFixed(6)) : null);
function measure(payload) {
  const { turnTokenUsage: u, model, reportedCostUsd } = JSON.parse(payload ?? "{}");
  if (
    !u ||
    u.localCommand ||
    u.usageStatus !== "complete" ||
    u.usageScope !== "main_agent" ||
    (u.hasSubagents && !u.otherUsage)
  )
    return {};
  const input = u.inputTokens,
    output = u.outputTokens,
    read = u.cachedInputTokens ?? 0,
    write = u.cacheCreationTokens ?? 0;
  if (![input, output, read, write, input - read - write].every(valid)) return {};
  const extraInput = u.otherUsage?.inputTokens ?? 0,
    extraOutput = u.otherUsage?.outputTokens ?? 0;
  let cost = valid(reportedCostUsd) ? reportedCostUsd : null;
  if (model && !extraInput && !extraOutput) {
    const price = priceUsage(
      rates,
      {
        model: settings.usageModelAliases?.[model] ?? model,
        speed: "standard",
        reportedCostUsd: cost,
        totals: {
          uncachedInputTokens: input - read - write,
          cacheCreationTokens: write,
          cachedInputTokens: read,
          outputTokens: output,
          reasoningTokens: 0,
        },
      },
      overrides,
    );
    if (price.costSource !== "unpriced") cost = price.costUsd;
  }
  return { input: input + extraInput, output: output + extraOutput, read, write, cost };
}

function collect(db) {
  db.exec("PRAGMA query_only=ON; BEGIN");
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mac_execution_routes'")
      .get()
  )
    return [];
  const trials = db
    .prepare(`WITH RECURSIVE history(root,id,thread) AS (
    SELECT run,run,thread FROM mac_execution_routes
    UNION SELECT h.root,r.run_id,r.thread_id FROM history h JOIN orchestration_v2_projection_runs r
      ON h.thread=r.thread_id AND (json_extract(r.payload_json,'$.restartContinuationOfRunId')=h.id
        OR json_extract(r.payload_json,'$.usageLimitContinuationOfRunId')=h.id)
  ) SELECT e.*,h.id,r.status,r.requested_at,r.completed_at,a.attempt_id,t.provider_turn_id,t.payload_json
    FROM history h JOIN mac_execution_routes e ON h.root=e.run
    JOIN orchestration_v2_projection_runs r ON r.run_id=h.id AND r.thread_id=h.thread
    LEFT JOIN orchestration_v2_projection_run_attempts a ON a.thread_id=h.thread AND a.run_id=h.id
    LEFT JOIN orchestration_v2_projection_provider_turns t ON t.thread_id=h.thread AND t.run_attempt_id=a.attempt_id
    ORDER BY e.created DESC,e.run,r.ordinal`)
    .all();
  const actions =
    db.prepare(`SELECT type,status,json_extract(payload_json,'$.toolName') tool FROM orchestration_v2_projection_turn_items
    WHERE run_id=? AND thread_id=? AND type IN ('dynamic_tool','command_execution')`);
  const results = [];
  for (const rows of Map.groupBy(trials, (r) => r.run).values()) {
    if (rows.some((r) => !r.completed_at)) continue;
    const first = rows[0],
      last = rows.at(-1);
    const actionsUsed = [...new Set(rows.map((r) => r.id))].flatMap((id) =>
      actions.all(id, first.thread),
    );
    const called = (name) => actionsUsed.some((a) => a.tool?.split(/__|[./:]/u).at(-1) === name);
    const actual =
      first.actual ??
      (called("computer_start")
        ? "standard"
        : called("computer_task")
          ? "stopped"
          : called("agent") || called("orbit_project_list")
            ? "mcp"
            : actionsUsed.some((a) => a.type === "command_execution")
              ? "native"
              : "none");
    const meters = rows.map((r) => measure(r.payload_json));
    const planner = !!first.session || (called("computer_task") && actual !== "standard");
    const total = (key, column) => sum([...meters.map((m) => m[key]), planner ? first[column] : 0]);
    const verified =
      last.status === "completed" &&
      first.verified === 1 &&
      !actionsUsed.some((a) => a.status === "failed");
    results.push({
      match: first.matched,
      route: first.chosen,
      verified,
      unknown: first.verified == null && last.status === "completed",
      failed:
        last.status !== "completed" ||
        first.verified === 0 ||
        actionsUsed.some((a) => a.status === "failed"),
      ambiguous: first.reason === "ambiguous",
      fallback: actual !== first.chosen && actual !== "none" && actual !== "stopped",
      retries: Math.max(0, new Set(rows.map((r) => r.attempt_id)).size - 1),
      ms: Date.parse(last.completed_at) - Date.parse(first.requested_at),
      turns: rows.filter((r) => r.provider_turn_id).length,
      planner: first.planner_turns ?? 0,
      input: total("input", "planner_input"),
      output: total("output", "planner_output"),
      cacheRead: total("read", "planner_read"),
      cacheWrite: total("write", "planner_write"),
      cost: total("cost", "planner_usd"),
    });
  }
  return results;
}

function summary(rows) {
  const times = rows
    .map((r) => r.ms)
    .filter(valid)
    .sort((a, b) => a - b);
  const total = (key) => sum(rows.map((r) => r[key]));
  const cost = total("cost"),
    wins = rows.filter((r) => r.verified).length;
  const count = (key) => rows.filter((r) => r[key]).length;
  return {
    task: rows[0].match.slice(0, 12),
    route: rows[0].route,
    runs: rows.length,
    verified: wins,
    failed: count("failed"),
    unknown: count("unknown"),
    ambiguous: count("ambiguous"),
    fallbacks: count("fallback"),
    retries: total("retries"),
    medianMs: times.length
      ? Math.round(
          (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2,
        )
      : null,
    mainTurns: total("turns"),
    plannerTurns: total("planner"),
    input: total("input"),
    output: total("output"),
    reads: total("cacheRead"),
    writes: total("cacheWrite"),
    usd: usd(cost),
    unpriced: rows.filter((r) => !valid(r.cost)).length,
    usdPerVerified: valid(cost) && wins ? usd(cost / wins) : null,
  };
}
const db = new DatabaseSync(join(dir, "statev2.sqlite"), { readOnly: true });
try {
  const grouped = Map.groupBy(collect(db), (row) => row.match);
  const output = [];
  for (const group of grouped.values()) {
    const variants = [...Map.groupBy(group, (r) => r.route).values()].map(summary);
    const eligible = variants.filter(
      (v) => v.runs >= 3 && !v.unknown && v.verified >= 3 && valid(v.usdPerVerified),
    );
    for (const row of variants) {
      const alternative = eligible.find(
        (v) =>
          v !== row &&
          row.verified / row.runs >= v.verified / v.runs &&
          row.usdPerVerified < v.usdPerVerified,
      );
      output.push({
        ...row,
        compare: eligible.includes(row) && alternative ? "lower cost vs " + alternative.route : "",
      });
    }
  }
  if (output.length) console.table(output);
  else console.log("No completed OI-5 requests recorded yet.");
  console.log(
    "Matched on project, task, provider, model, guard and fresh chat. Totals include retries and failures. Only verified outcomes qualify for comparisons.",
  );
} finally {
  db.close();
}
