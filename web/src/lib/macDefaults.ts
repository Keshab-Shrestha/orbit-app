import * as Schema from "effect/Schema";
import { isMacPlatform } from "@orbit/shared/keybindings";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import type { EnvironmentProject } from "@orbit/client-runtime/state/shell";
import type { EnvironmentId } from "@orbit/contracts";
import { getLocalStorageItem } from "../hooks/useLocalStorage";

/** The Windows or Linux app. */
export const portableDesktop = typeof window !== "undefined" && "__ORBIT_PORTABLE_DESKTOP__" in window;
/** A real Mac. Only parts that need macOS use this: the command bar, the companion, Mac workflows, releases. */
export const macHost =
  !portableDesktop &&
  typeof window !== "undefined" &&
  isMacPlatform(navigator.platform) &&
  // The page server of this copy (`pnpm web`) shows the same design as the Mac app.
  (import.meta.env.DEV || "__TAURI_INTERNALS__" in window || window.desktopBridge !== undefined);
/** The full Orbit design and its features. The name is from the time when only the Mac had them. */
export const macDesktop = macHost || portableDesktop;
/** How a text names the computer that runs Orbit. */
export const computerName = portableDesktop ? "computer" : "Mac";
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
