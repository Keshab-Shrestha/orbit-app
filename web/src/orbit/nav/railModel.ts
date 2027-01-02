/** Pure helpers of the icon rail. No React, so unit tests stay cheap. */
import { isAppModalPage, isSidebarUtilityPage } from "../../components/sidebar/mainAppLocation";

/** True when `pathname` is the page `href` or a child of it ("/settings/general" is in "/settings"). */
export function isRailPathActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * True when the chats pane may show on `pathname`: chat and thread routes only. Settings, Usage,
 * pull requests, project pages and the Orbit pages (`/orbit/*`) hide it (ADR-017).
 */
export function isChatPanePath(pathname: string): boolean {
  return !isAppModalPage(pathname) && !isSidebarUtilityPage(pathname);
}
