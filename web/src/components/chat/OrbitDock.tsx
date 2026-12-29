import { useState, useEffect } from "react";
import { ChevronUp } from "lucide-react";
import { TraceSignal } from "./TraceSignal";
import { ComposerBannerStack, type ComposerBannerStackItem } from "./ComposerBannerStack";
import { useTeamActivity } from "./TeamActivity";
import { visibleGoalProgress } from "@orbit/shared/goalProgress";
import { liveTeam, currentTeamStep, teamSummary } from "../../orbit/helpers/teamActivity";
import { useRightPanelStore } from "../../rightPanelStore";

export const compactNotice = (item: ComposerBannerStackItem) =>
  /^(usage-limit-recovery|branch-mismatch|background-work):/.test(item.id);

function Elapsed({ start }: { start: string }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.floor((now - Date.parse(start)) / 1000);
  if (!Number.isFinite(s) || s < 0) return null;
  return (
    <span className="shrink-0 tabular-nums text-muted-foreground">
      {s >= 3600
        ? Math.floor(s / 3600) + "h " + (Math.floor(s / 60) % 60) + "m"
        : s >= 60
          ? Math.floor(s / 60) + "m " + (s % 60) + "s"
          : s + "s"}
    </span>
  );
}

/** Says what the chat itself does not show: notices, the team, and a provider that waits. */
export function OrbitDock({
  working,
  started,
  notices,
  waiting,
  requests,
}: {
  working: boolean;
  started: string | null | undefined;
  notices: readonly ComposerBannerStackItem[];
  waiting: boolean;
  requests: boolean;
}) {
  const team = useTeamActivity();
  const [expanded, setExpanded] = useState("");
  const live = team ? liveTeam(team.rows) : [];
  const decision = live.find((r) => r.approval || (r.needsHelp && r.decision !== "recovery"));
  const notice = notices.find((n) => n.id.startsWith("usage-limit-recovery:")) ?? notices[0];
  const key = notice
    ? notices.map((n) => n.id).join("|")
    : live.length
      ? "team"
      : (started ?? "active");
  const open = expanded === key;
  if (!notice && !live.length && (!working || !waiting || requests)) return null;
  const summary =
    team && live.length
      ? (visibleGoalProgress(team.goal, team.rows)?.summary ?? teamSummary(team.rows))
      : null;
  const label = notice
    ? notice.id.startsWith("branch-mismatch:")
      ? "Branch changed"
      : notice.id.startsWith("usage-limit-recovery:")
        ? "Usage limit reached"
        : typeof notice.title === "string"
          ? notice.title
          : "Background work"
    : decision
      ? decision.name + " needs your input"
      : live.length
        ? (team?.schedulerNotice ?? currentTeamStep(live) ?? live[0]!.title)
        : "Waiting for a response";
  const alert = notice && !notice.id.startsWith("background-work:");
  const pattern = alert
    ? "stop"
    : decision
      ? "ask"
      : waiting
        ? "wait"
        : "busy";
  function showTeam() {
    if (!team) return;
    team.setTeamView(decision ? "Needs you" : "Activity");
    useRightPanelStore.getState().open(team.ref, "room");
  }
  return (
    <div
      className="orbit-live-dock"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setExpanded("");
        }
      }}
    >
      {open &&
        (notice ? (
          <div className="max-h-[35vh] w-full overflow-auto">
            <ComposerBannerStack items={notices} detached />
            {live.length > 0 && (
              <button className="p-2 text-xs underline" type="button" onClick={showTeam}>
                Open team activity
              </button>
            )}
          </div>
        ) : (
          <div className="orbit-live-detail">
            The provider is waiting for a response.
          </div>
        ))}
      <button
        type="button"
        className="orbit-live-pill"
        data-attention={!!decision || !!alert}
        aria-expanded={notice || !live.length ? open : undefined}
        title={
          !notice && live.length
            ? (decision ? "Open Needs you" : "Open team activity") + " · " + label
            : label
        }
        onClick={() => (!notice && live.length ? showTeam() : setExpanded(open ? "" : key))}
      >
        <TraceSignal
          pattern={pattern}
          live={!alert && !decision}
          className="text-[var(--orbit-live)]"
        />
        <span className="min-w-0 truncate">{label}</span>
        {notice && notices.length > 1 && <span>+{notices.length - 1}</span>}
        {summary && <span className="max-w-[45%] truncate text-muted-foreground">{summary}</span>}
        {working && started && !alert && <Elapsed start={started} />}
        <ChevronUp className={open ? "size-3.5 rotate-180" : "size-3.5"} />
      </button>
    </div>
  );
}
