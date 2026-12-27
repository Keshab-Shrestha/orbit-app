import { useTeamActivity } from "../../components/chat/TeamActivity";
import { headerStatus } from "./headerStatus";
import "./chat.css";

/** Keep the live region mounted so returning to idle is announced too. */
export function HeaderMeta({
  needsYou,
  working,
}: {
  readonly needsYou: boolean;
  readonly working: boolean;
}) {
  const team = useTeamActivity();
  const status = headerStatus({
    needsYou: needsYou || Boolean(team?.needsHelp),
    working: working || Boolean(team?.working),
  });
  return (
    <span
      data-orbit-header-meta
      className={status.tone === "ok" ? "sr-only" : "orbit-header-meta"}
      role="status"
      aria-live="polite"
    >
      {status.tone !== "ok" && (
        <span aria-hidden className={`orbit-header-meta__dot orbit-header-meta__dot--${status.tone}`} />
      )}
      {!needsYou && team?.decision ? (team.decision.approval ? "Approval requested" : "Answer needed") : status.label}
    </span>
  );
}
