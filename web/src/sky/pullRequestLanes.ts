import type { PullRequestInvolvement, PullRequestListEntry } from "@orbit/contracts";
import type { PullRequestGroup } from "../components/pullRequest/pullRequestList.logic";

export type PullRequestLane<Entry> = { readonly key: string; readonly label: string; readonly entries: ReadonlyArray<Entry> };

/** `isCore` lanes always show, so an empty one says that nothing waits there. */
const LANES = [
  { key: "review", label: "Needs your review", isCore: true },
  { key: "turn", label: "Needs your work", isCore: false },
  { key: "waiting", label: "Waiting for others", isCore: true },
  { key: "ready", label: "Ready to merge", isCore: true },
  { key: "team", label: "Other open pull requests", isCore: false },
  { key: "closed", label: "Merged and closed", isCore: false },
] as const;

function laneOf(entry: PullRequestListEntry, role: "review" | "author" | "other"): (typeof LANES)[number]["key"] {
  if (entry.state !== "open") return "closed";
  if (role === "review") return "review";
  const isBlocked = entry.isDraft || entry.mergeability === "conflicting" || entry.checksState === "failing" || entry.reviewDecision === "changes-requested";
  if (!isBlocked && entry.checksState === "passing" && entry.reviewDecision === "approved") return "ready";
  if (role === "other") return "team";
  return isBlocked ? "turn" : "waiting";
}

/** Sorts the listed pull requests by who must act next. The order inside a lane stays as sorted before. */
export function pullRequestLanes<Entry extends PullRequestListEntry>(
  groups: ReadonlyArray<PullRequestGroup<Entry>>,
  involvement: PullRequestInvolvement,
): ReadonlyArray<PullRequestLane<Entry>> {
  const placed = groups.flatMap((group) => {
    const role = group.key === "reviewRequested" || involvement === "reviewing" ? "review" : group.key === "authored" || involvement === "authored" ? "author" : "other";
    return group.entries.map((entry) => ({ entry, lane: laneOf(entry, role) }));
  });
  if (placed.length === 0) return [];
  return LANES.map(({ key, label, isCore }) => ({
    key, label, isCore, entries: placed.filter((item) => item.lane === key).map((item) => item.entry),
  })).filter((lane) => lane.entries.length > 0 || (lane.isCore && placed.some((item) => item.lane !== "closed")));
}
