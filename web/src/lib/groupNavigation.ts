import type { KeyboardEvent } from "react";
import { macDesktop } from "./macDefaults";

export function navigateGroup(event: KeyboardEvent<HTMLElement>) {
  if (
    !macDesktop ||
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing
  )
    return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const item = target.closest<HTMLElement>("button,a[href]");
  if (!item) return;
  const group = event.currentTarget;
  const assignments = group.matches('[aria-label="Assignment handoffs"]');
  const cards = assignments && item.matches(".map-node,.team-event");
  const local = assignments ? item.closest<HTMLElement>('[role="group"]') : group;
  if (assignments && !cards && !local) return;
  if (event.key === "Escape" && cards) {
    const active = group.querySelector<HTMLElement>(
      '[role="group"][aria-label="Assignment view"] button[aria-pressed="true"]',
    );
    if (active) {
      event.preventDefault();
      event.stopPropagation();
      active.focus();
    }
    return;
  }
  if (!["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const controls = Array.from(
    (local ?? group).querySelectorAll<HTMLElement>(
      cards ? "button.map-node,button.team-event" : "button,a[href]",
    ),
  ).filter((el) => !el.matches(':disabled,[aria-disabled="true"]') && el.getClientRects().length > 0);
  const i = controls.indexOf(item);
  if (i < 0 || controls.length < 2) return;
  const backward = event.key === "ArrowUp" || event.key === "ArrowLeft";
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? controls.length - 1
        : (i + (backward ? -1 : 1) + controls.length) % controls.length;
  event.preventDefault();
  event.stopPropagation();
  controls[next]?.focus();
}
