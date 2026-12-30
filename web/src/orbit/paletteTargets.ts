import { macDesktop } from "../lib/macDefaults";
import { AUTOMATIONS_TABS, LIBRARY_TABS, WORK_TABS, type TabDef } from "./pageTabs";
import type { LucideIcon } from "lucide-react";

import { ORBIT_PAGES, orbitPageMeta, type OrbitPageId } from "./orbitPages";

/** One place of the Orbit pages that the command palette can open (ADR-098). */
export interface OrbitPaletteTarget {
  readonly id: string;
  readonly title: string;
  readonly to: `/orbit/${OrbitPageId}`;
  readonly tab?: string;
  readonly searchTerms: ReadonlyArray<string>;
  readonly icon: LucideIcon;
}

/** Pages that redirect have no page of their own to open. */
const REDIRECT_ONLY: ReadonlyArray<OrbitPageId> = ["backup", "apps", "projects"];

const tabTargets = (
  to: OrbitPaletteTarget["to"],
  tabs: ReadonlyArray<TabDef<string>>,
): OrbitPaletteTarget[] =>
  tabs.map((tab) => ({
    id: `${to}?tab=${tab.id}`,
    title: tab.label,
    to,
    tab: tab.id,
    searchTerms: [tab.id, tab.label.toLowerCase()],
    icon: orbitPageMeta(to.slice("/orbit/".length) as OrbitPageId).icon,
  }));

/**
 * Every Orbit page, then the tabs worth a jump. Built from `ORBIT_PAGES` and the tab lists, so a new page or tab
 * shows here without a second edit.
 */
export function orbitPaletteTargets(): ReadonlyArray<OrbitPaletteTarget> {
  const pages = ORBIT_PAGES.filter((page) => !REDIRECT_ONLY.includes(page.id)).map(
    (page): OrbitPaletteTarget => ({
      id: page.path,
      title: page.label,
      to: page.path,
      searchTerms: [page.id, page.label.toLowerCase(), ...(page.id === "workspace" ? ["projects", "files"] : page.id === "agents" ? ["team", "bots", "workers"] : [])],
      icon: page.icon,
    }),
  );
  return [
    ...pages,
    ...tabTargets("/orbit/work", WORK_TABS.filter(tab => !macDesktop || tab.id !== "board")),
    ...tabTargets("/orbit/library", LIBRARY_TABS),
    ...tabTargets("/orbit/automations", AUTOMATIONS_TABS),
  ];
}
