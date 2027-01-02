import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

// A page with a list owns one empty column. Its parts draw the list there, so they keep their own state.
let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function setRailSlot(element: HTMLElement | null) {
  slot = element;
  for (const listener of listeners) listener();
}

/** The place for a page list. It is null when the page has no column, for example on a phone. */
export function useRailSlot() {
  return useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
}

/** True while the list of the page shows. The page then hides the same controls. */
export function useRailListOpen() {
  return useRailSlot() !== null;
}

/** Draws the list of a page in its column. Without a column it draws `fallback` in the page. */
export function RailPane({
  children,
  fallback = children,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const target = useRailSlot();
  return target ? createPortal(children, target) : fallback;
}

export function RailGroup({
  label,
  shrink,
  children,
}: {
  label: string;
  shrink?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="orbit-rail-group"
      data-shrink={shrink || undefined}
    >
      <span aria-hidden className="orbit-rail-heading">
        {label}
      </span>
      {children}
    </div>
  );
}

export function RailRow({
  active,
  icon,
  detail,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  icon?: ReactNode;
  detail?: ReactNode;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="orbit-rail-row"
      title={title}
      aria-current={active ? "true" : undefined}
      onClick={onClick}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {detail != null && <small className="max-w-[45%] shrink-0 truncate">{detail}</small>}
    </button>
  );
}
