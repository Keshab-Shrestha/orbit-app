import { useCallback } from "react";
import { spokenText } from "./spokenText";

// Only Orbit status components publish labels. Never interpret text from arbitrary pages,
// terminals, messages or accessibility nodes as commands or status payloads.
const labels = new Map<HTMLElement, string>();
export function useStatusLabel(label: string) {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node || !label) return;
      labels.set(node, label);
      return () => {
        labels.delete(node);
      };
    },
    [label],
  );
}

export function statusCounts() {
  const counts = new Map<string, number>();
  for (const [node, label] of labels) {
    if (
      !node.isConnected ||
      node.closest("[hidden],[inert],[aria-hidden=true],[data-testid=voice-pill-host]") ||
      !node.getClientRects().length ||
      getComputedStyle(node).visibility !== "visible"
    )
      continue;
    const safe = spokenText(label);
    counts.set(safe, (counts.get(safe) ?? 0) + 1);
  }
  return counts;
}

export function visibleStatus(counts = statusCounts()) {
  const items = Array.from(counts, ([label, count]) => (count === 1 ? label : count + " " + label));
  return items.length
    ? items.join(". ")
    : "No visible status labels here. Say voice help for available commands.";
}
