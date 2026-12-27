import { statusCounts, visibleStatus } from "./visibleStatus";
import { activeDialog } from "./voiceDialog";

// A bounded, local comparison of Orbit-published labels, never arbitrary page contents.
let previous: { href: string; at: number; counts: Map<string, number> } | undefined;
export function clearObservation() {
  previous = undefined;
}
export function observeChanges() {
  const now = Date.now();
  const href = location.href;
  const dialog = activeDialog();
  if (dialog || document.visibilityState === "hidden") {
    clearObservation();
    return "Close the dialog and return to the page to compare status.";
  }
  const counts = statusCounts();
  const summary = visibleStatus(counts);
  const last = previous;
  previous = { href, counts, at: now };
  if (!last || last.href !== href || now - last.at > 60000)
    return "Current Orbit status. " + summary + ". Ask again within a minute to compare.";
  const changes: string[] = [];
  for (const label of new Set([...last.counts.keys(), ...counts.keys()])) {
    const before = last.counts.get(label) ?? 0;
    const after = counts.get(label) ?? 0;
    if (before !== after) changes.push(label + " went from " + before + " to " + after);
  }
  if (!changes.length) return "No change in visible Orbit status.";
  return (
    changes.slice(0, 6).join(". ") +
    (changes.length > 6
      ? ". " + (changes.length - 6) + " other changes. Say read visible status."
      : ".")
  );
}
