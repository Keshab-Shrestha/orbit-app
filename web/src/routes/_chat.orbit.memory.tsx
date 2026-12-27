import { createFileRoute, useRouterState } from "@tanstack/react-router";

import { parseMemoryTab } from "../orbit/knowledge/MemoryTabs";
import { MemoryPage } from "../orbit/pages/Memory";

export const Route = createFileRoute("/_chat/orbit/memory")({
  validateSearch: (search: Record<string, unknown>) => ({ tab: parseMemoryTab(search.tab) }),
  component: MemoryRoute,
});

function MemoryRoute() {
  const { tab } = Route.useSearch();
  const navigate = Route.useNavigate();
  const target = useRouterState({ select: (s) => s.location.hash });
  return (
    <MemoryPage
      target={target}
      tab={tab}
      onTab={(next) => void navigate({ search: { tab: next }, replace: true })}
    />
  );
}
