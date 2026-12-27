import { useSyncExternalStore } from "react";
import { cancelPendingConfirmation } from "./confirmation";

export const featureLabels = {
  sounds: "Team update sounds",
  panel: "Open team activity automatically",
  drafts: "Chat draft commands",
  briefings: "Conversation briefings",
  replay: "Conversation replay",
} as const;

type Feature = keyof typeof featureLabels;
const changed = "orbit-voice-feature-change";
const key = (feature: Feature) => "orbit.visualVoice." + feature;

function subscribe(update: () => void) {
  window.addEventListener(changed, update);
  window.addEventListener("storage", update);
  return () => {
    window.removeEventListener(changed, update);
    window.removeEventListener("storage", update);
  };
}

export function setVoiceFeature(feature: Feature, enabled: boolean) {
  cancelPendingConfirmation();
  localStorage.setItem(key(feature), String(enabled));
  window.dispatchEvent(new Event(changed));
}

export function useVoiceFeature(feature: Feature) {
  return useSyncExternalStore(subscribe, () => {
    try {
      return feature === "sounds" ? localStorage.getItem(key(feature)) === "true" : localStorage.getItem(key(feature)) !== "false";
    } catch {
      return false;
    }
  }, () => true);
}
