import { createFileRoute } from "@tanstack/react-router";

import { UsagePage } from "../components/usage/UsagePage";
import { parseUsageTab } from "../components/usage/usageTabs";

export const Route = createFileRoute("/_chat/usage")({
  validateSearch: (search: Record<string, unknown>) => {
    const tab = parseUsageTab(search.tab);
    return {...(tab?{tab}:{}),...(tab==="system"&&typeof search.machine==="string"?{machine:search.machine}:{})};
  },
  component: UsageRoute,
});

function UsageRoute() {
  const { tab,machine } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <UsagePage
      systemOpen={tab==="system"}
      systemMachine={machine}
      onSystemOpen={()=>void navigate({search:{tab:"system"},replace:true})}
      sourcesOpen={tab === "sources"}
      onSourcesOpenChange={(open) =>
        void navigate({ search: open ? { tab: "sources" } : {}, replace: true })
      }
    />
  );
}
