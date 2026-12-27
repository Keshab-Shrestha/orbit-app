import { createFileRoute } from "@tanstack/react-router";

import { AutomationsPage } from "../orbit/pages/Automations";
import { AUTOMATIONS_TABS, AUTOMATIONS_TAB_ALIASES, parseTab } from "../orbit/pageTabs";

export const Route = createFileRoute("/_chat/orbit/automations")({
  validateSearch: (search: Record<string, unknown>) => ({ ...(typeof search.automation==="string" && search.automation ? {automation:search.automation}:{}), tab: parseTab(AUTOMATIONS_TABS, search.tab, AUTOMATIONS_TAB_ALIASES) }),
  component: AutomationsRoute,
});

function AutomationsRoute() {
  const { tab, automation } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <AutomationsPage key={automation} initial={automation} tab={tab} onTab={(next) => void navigate({ search: { tab: next }, replace: true })} />;
}
