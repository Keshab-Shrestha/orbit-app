import {useWorkSync} from "../../orbit/helpers/workSync";
import { use, useEffect, useEffectEvent } from "react";
import type { EnvironmentId } from "@orbit/contracts";
import { useEnvironmentQueryRefresh } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { phase } from "../../orbit/helpers/teamFlow";
import type { TeamAssignment } from "../../orbit/helpers/teamActivity";
import { BackgroundThreadContext } from "./backgroundThread";

export function useTeamSync(
  environmentId: EnvironmentId,
  rows: readonly TeamAssignment[],
  pending: boolean,
) {
  const background = use(BackgroundThreadContext);
  const enabled =
    !background &&
    (pending ||
      rows.some(
        (r) => r.active || r.status === "Queued" || r.needsHelp || r.status.startsWith("Waiting"),
      ));
  const goals = useEnvironmentQueryRefresh(
    enabled ? serverEnvironment.goals({ environmentId, input: {} }) : null,
  );
  const runs = useEnvironmentQueryRefresh(
    enabled ? serverEnvironment.taskRuns({ environmentId, input: { latestByTaskAndThread: true } }) : null,
  );
  const refresh = useEffectEvent(() => {
    if (!runs.isPending()) runs.refresh();
    if (!goals.isPending()) goals.refresh();
  });
  const transitions = JSON.stringify(
    rows.map((row) => [row.id, row.runtimeId, row.status, row.delivery, row.approval]),
  );
  useEffect(() => {
    if (!enabled || !rows.length) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden && navigator.onLine) refresh();
    }, 450);
    return () => window.clearTimeout(timer);
  }, [transitions, environmentId, enabled, rows.length]);
  useWorkSync(background?null:environmentId,enabled);
}

export function spokenWork(rows: readonly TeamAssignment[], now = Date.now()) {
  const working = rows.filter((r) => phase(r) === "Working");
  const timed = working
    .flatMap((row) => {
      const start = Date.parse(row.startedAt ?? "");
      return Number.isFinite(start) && start <= now ? [{ row, start }] : [];
    })
    .sort((a, b) => a.start - b.start);
  const first = timed[0];
  const names = [...new Set(working.map((r) => r.name))];
  const review = rows.filter((r) => phase(r) === "Review").length;
  const failed = rows.filter((r) => phase(r) === "Failed").length;
  if (!rows.length) return "No assignments in this chat.";
  const mins = first ? Math.floor((now - first.start) / 60000) : 0;
  return [
    working.length
      ? "Working now. " +
        names.slice(0, 6).join(", ") +
        (names.length > 6 ? " and " + (names.length - 6) + " more" : "")
      : "No agents are working right now",
    first &&
      (timed.length === working.length ? "Longest running" : "Earliest known start") +
        " is " +
        first.row.name +
        " on " +
        first.row.title.slice(0, 110) +
        ", " +
        (mins === 0 ? "under one minute" : mins + " minute" + (mins === 1 ? "" : "s")) +
        " since dispatch",
    rows.filter((r) => phase(r) === "Done").length + " of " + rows.length + " assignments done",
    failed && failed + " failed",
    review && review + " to review",
  ]
    .filter(Boolean)
    .join(". ");
}
