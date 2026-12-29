import type { ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { tickTextContent } from "../../lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { Craft } from "../../sky/Craft";
import type { RowPath } from "./MessagesTimeline.logic";
import { WorkEntryIcon } from "./TimelineToolActivityIcon";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import "./flightPath.css";

const ORBIT_HUE = 168;

/** The line, and the icon or craft on it, for one row. It stands in the margin, so text keeps its width. */
export function FlightMark({ path }: { readonly path: RowPath }) {
  const isCraft = path.mark === "live" || path.mark === "ask";
  return (
    <span aria-hidden className="flight" data-mark={path.mark} data-edge={path.edge}>
      {isCraft ? (
        <span className="flight-craft" ref={path.mark === "live" ? observeVisibleAnimation : undefined}>
          <Craft kind="pod" size={30} hue={ORBIT_HUE} state={path.mark === "ask" ? "waiting" : "working"} />
        </span>
      ) : path.icon ? (
        <span className="flight-mark">
          <WorkEntryIcon name={path.icon} className="size-[13px]" />
        </span>
      ) : null}
    </span>
  );
}

/** The step that runs now: its name, the clock of the turn, and the end of the live text. */
export function FlightBox({
  title,
  body,
  isCode = false,
  more = 0,
  since,
  expanded,
  onToggle,
}: {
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
      <span className="flight-box-head">
        <span className="min-w-0 truncate">{title}</span>
        {more > 0 ? <span className="shrink-0 font-normal text-muted-foreground">+{more} more</span> : null}
        {since ? (
          <span className="flight-box-time" ref={tickTextContent(() => formatWorkingTimerNow(since), true)} />
        ) : null}
        {onToggle ? (
          <ChevronDownIcon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-180")} />
        ) : null}
      </span>
      {body && !expanded ? (
        <span className={isCode ? "flight-code" : "flight-stream"}>
          <span>{body}</span>
        </span>
      ) : null}
    </>
  );
  return onToggle ? (
    <button type="button" className="flight-box" aria-expanded={expanded === true} onClick={onToggle}>
      {content}
    </button>
  ) : (
    <div className="flight-box">{content}</div>
  );
}
