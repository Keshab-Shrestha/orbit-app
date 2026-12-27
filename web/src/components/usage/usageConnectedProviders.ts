import type { ServerProvider, UsageProviderKind, UsageSummary } from "@orbit/contracts";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";

export type ConnectedProviderStatus = "usage" | "none" | "noReader" | "signIn";

export interface ConnectedProviderRow {
  readonly instanceId: string;
  readonly label: string;
  /** Null when the driver has no usage reader. */
  readonly kind: UsageProviderKind | null;
  readonly status: ConnectedProviderStatus;
  readonly totalTokens: number;
  readonly costUsd: number;
}

type ConnectedProvider = Pick<ServerProvider, "instanceId" | "driver" | "enabled" | "displayName"> & {
  readonly auth: Pick<ServerProvider["auth"], "status">;
};

function kindForDriver(driver: string): UsageProviderKind | null {
  return PROVIDER_ORDER.find((kind) => PROVIDER_PRESENTATION[kind].driverKind === driver) ?? null;
}

function bucketTotals(summary: UsageSummary | null, kind: UsageProviderKind, instanceId: string) {
  const empty = { totalTokens: 0, costUsd: 0 };
  if (summary === null) return empty;
  const sources = summary.sources.filter((source) => source.fingerprint.provider === kind);
  // Sources carry an owner only for readers that scan per instance (Claude). Without owners the
  // whole kind belongs to its first instance; ponytail: no finer split until those readers report owners.
  const owned = sources.some((source) => source.instanceId !== undefined)
    ? new Set(
        sources
          .filter((source) => source.instanceId === instanceId)
          .map((source) => source.fingerprint.resolvedHomePath),
      )
    : null;
  return summary.buckets
    .filter(
      (bucket) =>
        bucket.provider === kind &&
        (owned === null || (bucket.sourcePath !== undefined && owned.has(bucket.sourcePath))),
    )
    .reduce(
      (sum, bucket) => ({
        totalTokens:
          sum.totalTokens +
          bucket.totals.uncachedInputTokens +
          bucket.totals.cachedInputTokens +
          bucket.totals.cacheCreationTokens +
          bucket.totals.outputTokens,
        costUsd: sum.costUsd + bucket.costUsd,
      }),
      empty,
    );
}

/** One row per enabled provider instance, with or without usage in the summary's window. */
export function buildConnectedProviders(
  providers: readonly ConnectedProvider[],
  summary: UsageSummary | null,
  hiddenProviders: ReadonlySet<UsageProviderKind> = new Set(),
): readonly ConnectedProviderRow[] {
  const firstOfKind = new Set<UsageProviderKind>();
  const rows: ConnectedProviderRow[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const kind = kindForDriver(provider.driver);
    if (kind !== null && hiddenProviders.has(kind)) continue;
    const isFirst = kind !== null && !firstOfKind.has(kind);
    if (kind !== null) firstOfKind.add(kind);
    const totals =
      kind === null ? { totalTokens: 0, costUsd: 0 } : bucketTotals(summary, kind, provider.instanceId);
    const hasData = totals.totalTokens > 0 || totals.costUsd > 0;
    const hasOwners =
      kind !== null &&
      (summary?.sources ?? []).some(
        (source) => source.fingerprint.provider === kind && source.instanceId !== undefined,
      );
    // Unowned kind totals show once, on the first instance of that kind.
    const shown = hasData && (hasOwners || isFirst);
    const status: ConnectedProviderStatus = shown
      ? "usage"
      : provider.auth.status === "unauthenticated"
        ? "signIn"
        : kind === null
          ? "noReader"
          : "none";
    rows.push({
      instanceId: provider.instanceId,
      label: provider.displayName ?? PROVIDER_PRESENTATION[kind ?? "claude"].label,
      kind,
      status,
      totalTokens: shown ? totals.totalTokens : 0,
      costUsd: shown ? totals.costUsd : 0,
    });
  }
  return rows;
}

export function connectedProviderStatusText(
  row: ConnectedProviderRow,
  metric: "tokens" | "cost",
  format: { readonly tokens: (n: number) => string; readonly usd: (n: number) => string },
): string {
  switch (row.status) {
    case "usage":
      return metric === "cost" ? format.usd(row.costUsd) : `${format.tokens(row.totalTokens)} tokens`;
    case "signIn":
      return "Sign in to see usage";
    case "noReader":
      return "No usage reader for this provider";
    case "none":
      return "No usage in this period";
  }
}

export function summariesHaveUsage(summaries: readonly (UsageSummary | null)[]): boolean {
  return summaries.some((summary) =>
    summary?.buckets.some(
      (bucket) =>
        bucket.costUsd > 0 ||
        bucket.totals.uncachedInputTokens +
          bucket.totals.cachedInputTokens +
          bucket.totals.cacheCreationTokens +
          bucket.totals.outputTokens >
          0,
    ),
  );
}
