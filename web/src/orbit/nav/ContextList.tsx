import { ChevronRight, Search, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import "./contextList.css";

export function ListSearch({
  value,
  onChange,
  label,
  children,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  children?: ReactNode;
}) {
  return (
    <div className="context-search">
      <label>
        <Search size={14} aria-hidden />
        <input
          aria-label={label}
          placeholder={label}
          value={value}
          type="search"
          onChange={(e) => onChange(e.currentTarget.value)}
        />
      </label>
      {children}
    </div>
  );
}

export function ListSection({
  title,
  icon: Icon,
  count,
  active,
  show,
  children,
  searching,
  tone,
}: {
  title: string;
  icon: LucideIcon;
  count: number;
  active?: boolean;
  show?: () => void;
  children: ReactNode;
  searching: boolean;
  tone?: string;
}) {
  const [collapsed, collapse] = useState(false);
  const expanded = searching || !collapsed;
  const label = (expanded ? "Collapse " : "Expand ") + title;
  const heading = (
    <>
      <Icon size={15} aria-hidden />
      <span>{title}</span>
      <small>{count}</small>
    </>
  );
  const arrow = <ChevronRight size={14} aria-hidden className={expanded ? "rotate-90" : ""} />;
  return (
    <section className="context-section" aria-label={title} data-tone={tone}>
      <div className="context-heading">
        {show ? (
          <>
            <button
              type="button"
              aria-current={active || undefined}
              onClick={() => {
                collapse(false);
                show();
              }}
            >
              {heading}
            </button>
            <button
              type="button"
              aria-label={label}
              title={label}
              disabled={searching}
              aria-expanded={expanded}
              onClick={() => collapse(!collapsed)}
            >
              {arrow}
            </button>
          </>
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            disabled={searching}
            onClick={() => collapse(!collapsed)}
          >
            {heading}
            {arrow}
          </button>
        )}
      </div>
      {expanded && children}
    </section>
  );
}
export function ListEntry({
  title,
  description,
  leading,
  tail,
  active,
  onClick,
}: {
  title: string;
  description: string;
  leading: ReactNode;
  tail?: ReactNode;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="context-entry"
      aria-current={active || undefined}
      title={title + " · " + description}
      onClick={onClick}
    >
      {leading}
      <span className="context-copy">
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      {tail}
    </button>
  );
}
