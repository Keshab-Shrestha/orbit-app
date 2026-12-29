import { createFileRoute, redirect } from "@tanstack/react-router";

import { UsagePage } from "../components/usage/UsagePage";
import { parseUsageTab } from "../components/usage/usageTabs";

export const Route = createFileRoute("/_chat/usage")({
  validateSearch: (search: Record<string, unknown>) => {
    const tab = parseUsageTab(search.tab);
    return {...(tab?{tab}:{}),...(tab==="system"&&typeof search.machine==="string"?{machine:search.machine}:{})};
  },
  // Machine resources live in Activity. Keep the old System tab links.
  beforeLoad: ({ search: { tab, machine } }) => {
    if (tab === "system")
      throw redirect({ to: "/orbit/fleet", search: machine ? { machine } : {}, replace: true });
  },
  component: UsageRoute,
});

function UsageRoute() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <UsagePage
      sourcesOpen={tab === "sources"}
      onSourcesOpenChange={(open) =>
        void navigate({ search: open ? { tab: "sources" } : {}, replace: true })
      }
    />
  );
}
