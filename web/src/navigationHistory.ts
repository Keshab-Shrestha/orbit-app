import { useSyncExternalStore } from "react";

export type HistoryDirection = "back" | "forward";

/** Old WebKit has no Navigation API. */
const navigationApi = (): Navigation | undefined => (window as Partial<Window>).navigation;

function subscribeToNavigationHistory(onChange: () => void): () => void {
  const navigation = navigationApi();
  navigation?.addEventListener("currententrychange", onChange);
  return () => navigation?.removeEventListener("currententrychange", onChange);
}

export function canNavigateHistory(direction: HistoryDirection): boolean {
  const navigation = navigationApi();
  // Without the API the ends of the history are unknown. A step past the end does nothing.
  if (!navigation) return true;
  return direction === "back" ? navigation.canGoBack : navigation.canGoForward;
}

export function navigateHistory(direction: HistoryDirection) {
  if (direction === "back") window.history.back();
  else window.history.forward();
}

export function useCanNavigateHistory(direction: HistoryDirection): boolean {
  return useSyncExternalStore(subscribeToNavigationHistory, () => canNavigateHistory(direction));
}
