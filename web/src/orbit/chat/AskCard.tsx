import { ChevronRightIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import "./chat.css";

export interface AskCardProps {
  /** Words next to the dot. Default: "Orbit asks first". */
  readonly label?: string;
  /** One line: the title, a command (set `mono`) or a question. */
  readonly title: string;
  readonly mono?: boolean;
  /** Small text before the chevron, for example "+4 -1". */
  readonly meta?: string;
  /** Icon buttons on the collapsed row (Allow, Decline, Answer). */
  readonly actions?: ReactNode;
  readonly ariaLabel: string;
  readonly defaultOpen?: boolean;
  /** Details shown after the row is expanded. */
  readonly children?: ReactNode;
  readonly dataItemType?: string;
}

/** One compact row (amber dot, words, title, chevron, actions); the details open on click. */
export function AskCard({
  label = "Orbit asks first",
  title,
  mono = false,
  meta,
  actions,
  ariaLabel,
  defaultOpen = false,
  children,
  dataItemType,
}: AskCardProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  return (
    <div role="group" aria-label={ariaLabel} data-v2-item-type={dataItemType} data-orbit-ask-card className="orbit-ask">
      <div className="orbit-ask__row">
        <button
          type="button"
          className="orbit-ask__toggle"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
        >
          <span aria-hidden className="orbit-ask__dot" />
          <span className="orbit-ask__label">{label}</span>
          <span className={`orbit-ask__title${mono ? " orbit-ask__title--mono" : ""}`}>{title}</span>
          {meta ? <span className="orbit-ask__meta">{meta}</span> : null}
          <ChevronRightIcon aria-hidden className={`orbit-ask__chev${open ? " orbit-ask__chev--open" : ""}`} />
        </button>
        {actions ? <div className="orbit-ask__actions">{actions}</div> : null}
      </div>
      <div id={panelId} hidden={!open} className="orbit-ask__body">
        {open ? children : null}
      </div>
    </div>
  );
}
