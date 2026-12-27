import { createFileRoute } from "@tanstack/react-router";

import { macDesktop } from "../lib/macDefaults";
import { LibraryPage } from "../orbit/pages/Library";
import { LIBRARY_TABS, parseTab, type LibraryTab } from "../orbit/pageTabs";

export const Route = createFileRoute("/_chat/orbit/library")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab: LibraryTab; item?: string; skillView?: "pending" | "mine" | "shared" } => ({
    tab: parseTab(LIBRARY_TABS, search.tab),
    ...(macDesktop && typeof search.item === "string" && search.item ? { item: search.item } : {}),
    ...(search.skillView === "pending" ||
    search.skillView === "mine" ||
    (macDesktop && search.skillView === "shared")
      ? { skillView: search.skillView }
      : {}),
  }),
  component: LibraryRoute,
});

function LibraryRoute() {
  const { tab, skillView, item } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <LibraryPage
      tab={tab}
      item={item}
      skillView={skillView}
      onTab={(next, id) =>
        void navigate({ search: { tab: next, ...(id ? { item: id } : {}) }, replace: true })
      }
    />
  );
}
