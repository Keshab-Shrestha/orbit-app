import { useSyncExternalStore } from "react";
import { teamSummary, type TeamAssignment } from "../helpers/teamActivity";

export const levels = ["Silent", "Essential", "Briefing", "Live"] as const;
export type Narration = typeof levels[number];
const key = "orbit.teamNarration";
const changed = "orbit-team-narration";

export function narration(): Narration {
  try {
    return levels.find(level => level === localStorage.getItem(key)) ?? "Silent";
  } catch {
    return "Silent";
  }
}

export function setNarration(level: Narration) {
  localStorage.setItem(key, level);
  window.dispatchEvent(new Event(changed));
}

function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

export const useNarration = () => useSyncExternalStore(subscribe, narration, () => "Silent" as const);

export function announcement(previous: readonly TeamAssignment[], current: readonly TeamAssignment[], level: Narration) {
  if (level === "Silent" || !current.length) return null;
  const before = new Map(previous.map(row => [row.id, row]));
  const changes = current.filter(row => {
    const old = before.get(row.id);
    return old?.status !== row.status || old.needsHelp !== row.needsHelp;
  });
  if (!changes.length) return null;
  const decisions = changes.filter(row => row.needsHelp || row.status === "Failed");
  if (decisions.length) return decisions.map(row => row.name + (row.needsHelp ? " needs you." : " reported a failure.")).join(" ");
  if (current.every(row => row.status === "Result returned")) return "All assignments returned. Review the evidence.";
  if (level === "Essential") return null;
  if (level === "Briefing") return teamSummary(current);
  return changes.map(row => row.name + ". " + row.status + ".").join(" ");
}

const quietKey = "orbit.teamQuietHours";
export function quietHours() {
  try {
    return localStorage.getItem(quietKey) === "true";
  } catch {
    return false;
  }
}
export const useQuietHours = () => useSyncExternalStore(subscribe, quietHours, () => false);
export function setQuietHours(enabled: boolean) {
  localStorage.setItem(quietKey, String(enabled));
  window.dispatchEvent(new Event(changed));
}

export function isQuiet(enabled: boolean, hour: number) {
  return enabled && (hour >= 22 || hour < 8);
}

export function effectiveLevel(global: Narration, local: Narration | null) {
  return global === "Silent" ? global : local ?? global;
}

export function useProjectNarration(project: string | null) {
  const global = useNarration();
  const projectKey = "orbit.narration.project." + project;
  const local = useSyncExternalStore(subscribe, () => {
    try {
      return project ? levels.find(level => level === localStorage.getItem(projectKey)) ?? null : null;
    } catch {
      return null;
    }
  }, () => null);
  return {
    local, global, level: effectiveLevel(global, local),
    set(value: Narration | null) {
      if (!project) return "Project unavailable.";
      try {
        if (value) localStorage.setItem(projectKey, value);
        else localStorage.removeItem(projectKey);
        window.dispatchEvent(new Event(changed));
        return (value ? "Project override. " : "Using global setting. ") + effectiveLevel(global, value);
      } catch {
        return "Could not save project narration.";
      }
    },
  };
}
