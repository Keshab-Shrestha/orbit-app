/** Pure helpers of the icon rail. No React, so unit tests stay cheap. */
import { isAppModalPage, isSidebarUtilityPage } from "../../components/sidebar/mainAppLocation";

/** Shared responsive width used by the rail and its neighbouring panes. */
export const ORBIT_RAIL_WIDTH = "var(--orbit-nav-width, 2.5rem)";

/** True when `pathname` is the page `href` or a child of it ("/settings/general" is in "/settings"). */
export function isRailPathActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The pages that draw their own list in the rail. */
const LIST_PAGES: Readonly<Record<string, string>> = {
  "/orbit/agents": "Agents",
  "/orbit/automations": "Automations",
  "/orbit/library": "Library",
  "/orbit/memory": "Memory",
  "/orbit/workspace": "Workspace",
};

/** The name of the page when it has a list for the rail. With `inline`, Memory and Workspace choose their items in the page. */
export function railListLabel(
  pathname: string,
  inline = false,
): string | null {
  if (inline && (pathname === "/orbit/memory" || pathname === "/orbit/workspace")) return null;
  return LIST_PAGES[pathname] ?? null;
}

/** True when the page draws its own list in the side pane. On other pages the pane stays closed, and never shows the chats. */
export function hasPagePane(pathname: string, inline = false): boolean {
  return railListLabel(pathname, inline) !== null || (inline && pathname === "/orbit/work");
}

/**
 * True when the chats pane may show on `pathname`: chat and thread routes only. Settings, Usage,
 * pull requests, project pages and the Orbit pages (`/orbit/*`) hide it (ADR-017).
 */
export function isChatPanePath(pathname: string): boolean {
  return !isAppModalPage(pathname) && !isSidebarUtilityPage(pathname);
}
