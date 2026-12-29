import { ChevronRightIcon, CircleAlertIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import "./chat.css";

export interface AskCardProps {
  /** Words for a screen reader. Default: "Orbit asks first". */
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
  /** Named answers under the details. They stay when the details are closed. */
  readonly footer?: ReactNode;
  readonly dataItemType?: string;
}

/** A question with its details and named answers. A click on the question closes the details. */
export function AskCard({
  label = "Orbit asks first",
  title,
  mono = false,
  meta,
  actions,
  ariaLabel,
  defaultOpen = false,
  children,
  footer,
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
          <CircleAlertIcon aria-hidden className="orbit-ask__icon" />
          <span className="sr-only">{label} </span>
          <span className={`orbit-ask__title${mono ? " orbit-ask__title--mono" : ""}`}>{title}</span>
          {meta ? <span className="orbit-ask__meta">{meta}</span> : null}
          <ChevronRightIcon aria-hidden className={`orbit-ask__chev${open ? " orbit-ask__chev--open" : ""}`} />
        </button>
        {actions ? <div className="orbit-ask__actions">{actions}</div> : null}
      </div>
      <div id={panelId} hidden={!open} className="orbit-ask__body">
        {open ? children : null}
      </div>
      {footer ? <div className="orbit-ask__footer">{footer}</div> : null}
    </div>
  );
}
