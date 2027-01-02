import { macDesktop } from "../../lib/macDefaults";
import { useSyncExternalStore } from "react";

const key = "orbit.readingMode";
const changed = "orbit-reading-mode";

function readMode() {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export function useAmbient(hasPicture: boolean) {
  const saved = useSyncExternalStore(subscribe, readMode, () => null);
  return macDesktop || (saved === null ? hasPicture : saved === "ambient");
}

export function setAmbient(enabled: boolean) {
  if (macDesktop) return;
  window.localStorage.setItem(key, enabled ? "ambient" : "focus");
  window.dispatchEvent(new Event(changed));
}

const densityKey = "orbit.compact";

function readCompact() {
  try {
    return localStorage.getItem(densityKey) === "true";
  } catch {
    return false;
  }
}

export const useCompact = () => useSyncExternalStore(subscribe, readCompact, () => false);

export function setCompact(enabled: boolean) {
  localStorage.setItem(densityKey, String(enabled));
  window.dispatchEvent(new Event(changed));
}
