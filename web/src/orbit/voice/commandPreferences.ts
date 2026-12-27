import { clearCommandHistory } from "./commandHistory";
import { cancelPendingConfirmation } from "./confirmation";
import { useSyncExternalStore } from "react";

const key = "orbit.voiceCommands.enabled";
const change = "orbit-command-preferences";

export function commandsEnabled() {
  try {
    return localStorage.getItem(key) !== "false";
  } catch {
    return false;
  }
}

export function setCommandsEnabled(enabled: boolean) {
  cancelPendingConfirmation();
  if (!enabled) clearCommandHistory();
  localStorage.setItem(key, String(enabled));
  window.dispatchEvent(new Event(change));
}

function subscribe(refresh: () => void) {
  window.addEventListener(change, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(change, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export const useCommandsEnabled = () => useSyncExternalStore(subscribe, commandsEnabled, () => false);
