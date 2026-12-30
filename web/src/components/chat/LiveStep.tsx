import type { ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { tickTextContent } from "../../lib/tickTextContent";
import { WorkEntryIcon, type WorkEntryIconName } from "./TimelineToolActivityIcon";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import "./liveStep.css";

/** The step that runs now: its name, the clock of the turn, and the end of the live text. */
export function LiveStep({
  icon,
  title,
  body,
  isCode = false,
  more = 0,
  since,
  expanded,
  onToggle,
}: {
  readonly icon: WorkEntryIconName;
  readonly title: ReactNode;
  readonly body?: string | undefined;
  readonly isCode?: boolean;
  /** Other steps that run at the same time. */
  readonly more?: number;
  readonly since: string | null | undefined;
  readonly expanded?: boolean;
  readonly onToggle?: (() => void) | undefined;
}) {
  const content = (
    <>
      <span className="live-step-head">
        <WorkEntryIcon name={icon} className="live-step-icon" />
        <span className="live-step-title">{title}</span>
        {more > 0 ? <span className="shrink-0 font-normal text-muted-foreground">+{more} more</span> : null}
        {since ? (
          <span className="live-step-time" ref={tickTextContent(() => formatWorkingTimerNow(since), true)} />
        ) : null}
        {onToggle ? (
          <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-180")} />
        ) : null}
      </span>
      {body && !expanded ? (
        <span className={isCode ? "live-code" : "live-stream"}>
          <span>{body}</span>
        </span>
      ) : null}
    </>
  );
  return onToggle ? (
    <button type="button" className="live-step" aria-expanded={expanded === true} onClick={onToggle}>
      {content}
    </button>
  ) : (
    <div className="live-step">{content}</div>
  );
}
