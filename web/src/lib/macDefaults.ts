import * as Schema from "effect/Schema";
import { isMacPlatform } from "@orbit/shared/keybindings";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import type { EnvironmentProject } from "@orbit/client-runtime/state/shell";
import type { EnvironmentId } from "@orbit/contracts";
import { getLocalStorageItem } from "../hooks/useLocalStorage";

const portableDesktop = typeof window !== "undefined" && "__ORBIT_PORTABLE_DESKTOP__" in window;
export const macDesktop =
  !portableDesktop &&
  typeof window !== "undefined" &&
  isMacPlatform(navigator.platform) &&
  ("__TAURI_INTERNALS__" in window || window.desktopBridge !== undefined);
export const desktopAppearance = macDesktop || portableDesktop;
export const defaultSchema = Schema.NullOr(Schema.String);
export type MacDefault = "agent" | "project";
export function preferenceKey(kind: MacDefault, machine: EnvironmentId) {
  return "orbit:mac-default:v1:" + kind + ":" + machine;
}
export function readMacDefault(kind: MacDefault, machine: EnvironmentId | null) {
  if (!macDesktop || !machine) return null;
  try {
    return getLocalStorageItem(preferenceKey(kind, machine), defaultSchema);
  } catch {
    return null;
  }
}

// Resolve against the current catalog. Never grant access to an arbitrary saved path.
export function preferredChatProject(
  projects: readonly EnvironmentProject[],
  machine: EnvironmentId | null,
) {
  const id = readMacDefault("project", machine);
  if (!id || !machine) return null;
  const project = projects.find(
    (p) => p.environmentId === machine && p.id === id && p.archivedAt == null,
  );
  return project ? scopeProjectRef(machine, project.id) : null;
}
