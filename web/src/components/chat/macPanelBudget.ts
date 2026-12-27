import { createContext } from "react";

export type PanelReservation = { width: number; dismiss: () => void };
export const MacPanelBudget = createContext<((panel: PanelReservation | null) => void) | null>(null);

// Use the desired sidebar width even when temporarily folded. Measuring the
// collapsed sidebar instead causes it to oscillate on each resize.
export function foldConversations(viewport: number, sidebar: number, panel: number) {
  return panel > 0 && viewport - sidebar - panel < 480;
}
