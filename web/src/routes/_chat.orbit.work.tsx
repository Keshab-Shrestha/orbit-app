import { createFileRoute } from "@tanstack/react-router";

import { WorkPage } from "../orbit/pages/Work";
import { parseBoardView } from "../orbit/helpers/boardViews";
import { WORK_TABS, parseTab } from "../orbit/pageTabs";

export const Route = createFileRoute("/_chat/orbit/work")({
  validateSearch: (search: Record<string, unknown>) => ({
    tab: parseTab(WORK_TABS, search.tab),
    ...(search.view === undefined ? {} : { view: parseBoardView(search.view) }),
    ...(typeof search.run === "string" && search.run ? { run: search.run } : {}),
    ...(typeof search.machine === "string" && search.machine ? { machine: search.machine } : {}),
    ...(typeof search.agent === "string" && search.agent !== "" ? { agent: search.agent } : {}),
  }),
  component: WorkRoute,
});

function WorkRoute() {
  const { tab, agent, view, run, machine } = Route.useSearch();
  const navigate = Route.useNavigate();
  return <WorkPage sourceRunId={run} tab={tab} agent={agent} view={view} machine={machine}
    onMachine={(next) => void navigate({ search: { tab: "runs", ...(next ? { machine: next } : {}) }, replace: true })}
    onView={(next) => void navigate({ search: { tab, view: next, ...(agent ? { agent } : {}) }, replace: true })}
    onTab={(next) => void navigate({ search: { tab: next }, replace: true })} />;
}
