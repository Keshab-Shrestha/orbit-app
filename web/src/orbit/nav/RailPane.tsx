import { useAtomValue } from "@effect/atom-react";
import { PanelLeftCloseIcon } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useSidebar, useSidebarVisibility } from "../../components/ui/sidebar";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";

// The rail owns one empty element. The open page draws its list there, so the page keeps its own state.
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

/** The place for a page list. It is null when the window has no rail, for example on a phone. */
export function useRailSlot() {
  return useSyncExternalStore(
    subscribe,
    () => slot,
    () => null,
  );
}

/** True while the list of the page is open in the rail. The page then hides the same controls. */
export function useRailListOpen() {
  const open = useSidebarVisibility();
  return useRailSlot() !== null && open;
}

/** Draws the list of a page in the rail. Without a rail it draws `fallback` in the page. */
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

/** The top row of an open list. It closes the list and leaves the page open. */
export function RailBack({ label, className }: { label: string; className?: string }) {
  const { toggleSidebar } = useSidebar();
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "sidebar.toggle",
  );
  return (
    <button
      type="button"
      data-testid="rail-back"
      aria-label={`Collapse ${label} list`}
      title={shortcut ? `Compact sidebar (${shortcut})` : "Compact sidebar"}
      className={cn("orbit-rail-back", className)}
      onClick={toggleSidebar}
    >
      <span className="truncate">{label}</span>
      <PanelLeftCloseIcon aria-hidden />
    </button>
  );
}
