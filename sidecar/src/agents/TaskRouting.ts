import {
  ProviderInstanceId,
  TaskRoutingPolicy as Policy,
  isProviderAvailable,
  type ModelSelection,
  type ProjectId,
  type RuntimeMode,
  type ServerProvider,
} from "@orbit/contracts";
import { summarizePerformance, type AgentOutcome } from "@orbit/shared/agentPerformance";
import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { claimTrial, preference } from "../improve/RoutingTrials.ts";
import { cheaper, prediction, wholeTasks } from "../improve/TaskForecast.ts";
import type { Measurements } from "../improve/MeasuredWork.ts";
import { UsageService } from "../usage/UsageService.ts";
import { category, agentOutcomes, projectOutcomes } from "./AgentEvaluation.ts";

type Db = SqlClient.SqlClient;
export const defaults: Policy = {
  selective: true,
  automatic: false,
  crossProvider: false,
  models: [],
};
const stored = Schema.fromJsonString(Policy);
export const readRouting = Effect.fn("routing.read")(function* (db: Db) {
  yield* db`CREATE TABLE IF NOT EXISTS mac_task_routing(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, policy TEXT NOT NULL)`;
  const [saved] = yield* db<{
    revision: number;
    policy: string;
  }>`SELECT revision,policy FROM mac_task_routing WHERE id=1`;
  return saved
    ? { revision: saved.revision, policy: yield* Schema.decodeEffect(stored)(saved.policy) }
    : { revision: 0, policy: defaults };
});
export const saveRouting = Effect.fn("routing.write")(function* (
  db: Db,
  revision: number,
  policy: Policy,
) {
  const text = yield* Schema.encodeEffect(stored)(policy);
  const rows = yield* db`INSERT INTO mac_task_routing(id,revision,policy) SELECT 1,1,${text}
   WHERE ${revision}=0 OR EXISTS(SELECT 1 FROM mac_task_routing WHERE id=1)
   ON CONFLICT(id) DO UPDATE SET policy=excluded.policy,revision=mac_task_routing.revision+1
   WHERE mac_task_routing.revision=${revision} RETURNING revision`;
  return rows.length === 1;
});

type Candidate = Policy["models"][number];
type Route = {
  category?: string;
  version?: string;
  experiment?: string;
  selection: ModelSelection;
  reason: string;
  changed: boolean;
};
function compare(value: number | null, reference: number | null) {
  return value === null || !reference ? 0 : Math.max(-1, Math.min(1, 1 - value / reference));
}

export function providerPenalty(rows: readonly Pick<AgentOutcome, "outcome">[]) {
  const recent = rows.slice(0, 5);
  if (recent.length < 2 || recent[0]?.outcome !== "provider") return 0;
  const failures = recent.filter((r) => r.outcome === "provider").length;
  return failures >= 2 ? Math.min(0.75, failures * 0.16) : 0;
}

function rank(candidate: Candidate, history: readonly AgentOutcome[], kind: string, load: number) {
  const own = history.filter(
    (r) => r.instance === candidate.instanceId && r.requested === candidate.model,
  );
  const penalty = providerPenalty(own);
  const stats = summarizePerformance(own.filter((r) => r.outcome !== "provider"));
  const n = stats.scored;
  const confidence = n < 3 ? 0 : n / (n + 4);
  const baseline = summarizePerformance(history.filter((r) => r.outcome !== "provider"));
  const reliable = n ? (stats.completed - stats.failed) / n : 0;
  const first = n ? (2 * stats.first - n) / n : 0;
  const verified = n ? (stats.accepted + stats.verified) / (2 * n) : 0;
  const rating =
    stats.rating === null ? 0 : ((stats.rating - 3) / 2) * Math.min(1, stats.rated / 4);
  const speed = stats.timed >= 3 ? compare(stats.durationMs, baseline.durationMs) : 0;
  const efficient = stats.metered >= 3 ? compare(stats.tokens, baseline.tokens) : 0;
  const quality = 0.4 * reliable + 0.22 * first + 0.22 * verified + 0.16 * rating;
  const score =
    (candidate.kind === kind ? 0.24 : 0) +
    (candidate.economy ? (kind === "quick" ? 0.18 : 0.06) : 0) +
    confidence *
      (kind === "quick"
        ? 0.48 * quality + 0.35 * speed + 0.17 * efficient
        : 0.85 * quality + 0.09 * speed + 0.06 * efficient) -
    Math.max(0, load - 80) / 100;
  return {
    score: score - penalty,
    reason: [
      penalty ? "recent provider failures" : "",
      kind === "other" ? "General task" : kind + " task",
      n >= 3 ? stats.completed + "/" + n + " completed on similar work" : "Approved model order",
      candidate.economy ? "economy preference" : "",
      load >= 80 ? "limited remaining capacity" : "",
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

export const chooseModel = Effect.fn("routing.choose")(function* (
  db: Db,
  policy: Policy,
  input: {
    project: ProjectId;
    trialAgent?: string | null | undefined;
    brief: string;
    kind?: string | undefined;
    base: ModelSelection;
    runtime: RuntimeMode;
    providers: readonly ServerProvider[];
    allowed: (instanceId: ProviderInstanceId) => Effect.Effect<boolean>;
  },
) {
  const fallback: Route = {
    selection: input.base,
    changed: false,
    reason: "No eligible approved alternative · existing model",
  };
  const kind = input.kind ?? category(input.brief);
  const now = yield* Clock.currentTimeMillis;
  const available = new Map<string, boolean>();
  const candidates: Array<{ item: Candidate; load: number }> = [];
  for (const item of policy.models) {
    if (item.kind !== "all" && item.kind !== kind) continue;
    if (!policy.crossProvider && item.instanceId !== input.base.instanceId) continue;
    const provider = input.providers.find((p) => p.instanceId === item.instanceId);
    if (
      !provider ||
      !provider.enabled ||
      !provider.installed ||
      provider.status !== "ready" ||
      !isProviderAvailable(provider) ||
      provider.auth.status === "unauthenticated" ||
      (provider.supportedRuntimeModes && !provider.supportedRuntimeModes.includes(input.runtime))
    )
      continue;
    const model = provider.models.find((m) => m.slug === item.model && !m.isLegacy);
    if (!model) continue;
    if (!available.has(item.instanceId))
      available.set(item.instanceId, yield* input.allowed(item.instanceId));
    if (!available.get(item.instanceId)) continue;
    const windows =
      provider.usageLimits?.windows.filter(
        (w) =>
          (!w.resetsAt || Date.parse(w.resetsAt) > now) &&
          (!w.modelIds?.length ||
            w.modelIds.includes(item.model) ||
            model.aliases?.some((a) => w.modelIds?.includes(a))),
      ) ?? [];
    const load = Math.max(0, ...windows.map((w) => w.usedPercent));
    if (load >= 100) continue;
    candidates.push({ item, load });
  }
  if (!candidates.length) return fallback;
  const usage = yield* Effect.serviceOption(UsageService);
  const prices =
    usage._tag === "Some" && usage.value.cachedRates
      ? yield* usage.value.cachedRates.pipe(
          Effect.timeout("120 millis"),
          Effect.catchCause(() => Effect.undefined),
        )
      : undefined;
  const measures: Measurements = { rows: [], prices };
  const recent = yield* agentOutcomes(db, input.project, [], measures).pipe(
    Effect.timeout("620 millis"),
    Effect.catchCause(() => Effect.succeed(null)),
  );
  const history = (recent ?? (yield* projectOutcomes(db, input.project))).filter(
    (row) => row.category === kind,
  );
  const costs = recent
    ? wholeTasks(measures.rows).filter(
        (row) => row.category === kind && (!input.trialAgent || row.agent === input.trialAgent),
      )
    : [];
  const options = candidates.map(({ item, load }) => ({
    item,
    load,
    ...rank(item, history, kind, load),
  }));
  const comparable = (item: Candidate) => {
    const version = input.providers.find((p) => p.instanceId === item.instanceId)?.version;
    return costs.filter(
      (row) =>
        row.instance === item.instanceId &&
        row.requested === item.model &&
        row.automatic &&
        !row.experiment &&
        (row.version ?? null) === (version ?? null),
    );
  };
  const ranked = options.sort((a, b) => b.score - a.score)[0]!;
  const ordinary =
    policy.automatic && ranked.item.economy
      ? options.reduce((best, option) => {
          if (
            !option.item.economy ||
            option.item.instanceId !== ranked.item.instanceId ||
            ranked.score - option.score > 0.05 ||
            option.load >= 80 ||
            providerPenalty(
              history.filter(
                (row) =>
                  row.instance === option.item.instanceId && row.requested === option.item.model,
              ),
            )
          )
            return best;
          return cheaper(comparable(option.item), comparable(best.item)) ? option : best;
        }, ranked)
      : ranked;
  const trial =
    policy.automatic && input.trialAgent && options.length > 1
      ? yield* preference(db, input.project, kind, input.trialAgent, now).pipe(
          Effect.orElseSucceed(() => null),
        )
      : null;
  const target =
    trial &&
    options.find((o) => o.item.instanceId === trial.instance && o.item.model === trial.target);
  const version = input.providers.find((p) => p.instanceId === ordinary.item.instanceId)?.version;
  const apply =
    trial &&
    target &&
    ordinary.item.model === trial.previous &&
    ordinary.item.instanceId === trial.instance &&
    (version ?? null) === trial.version &&
    ordinary.score - target.score <= 0.06 &&
    !providerPenalty(
      history.filter((r) => r.instance === trial.instance && r.requested === trial.target),
    ) &&
    candidates.some((c) => c.item === target.item && c.load < 80) &&
    (yield* claimTrial(db, trial).pipe(Effect.orElseSucceed(() => false)));
  const best = apply && target ? target : ordinary;
  const selectedVersion = input.providers.find(
    (p) => p.instanceId === best.item.instanceId,
  )?.version;
  const estimate = prediction(
    costs.filter(
      (row) =>
        row.instance === best.item.instanceId &&
        row.requested === best.item.model &&
        (!row.version || row.version === selectedVersion),
    ),
  );
  const changed =
    best.item.instanceId !== input.base.instanceId || best.item.model !== input.base.model;
  return {
    changed,
    selection: changed ? { instanceId: best.item.instanceId, model: best.item.model } : input.base,
    category: kind,
    ...(selectedVersion ? { version: selectedVersion } : {}),
    ...(apply && trial ? { experiment: trial.id } : {}),
    reason:
      best.reason +
      (best !== ranked && !apply ? " · Lower verified task cost" : "") +
      estimate +
      (apply ? " · Approved routing trial" : ""),
  } satisfies Route;
});
