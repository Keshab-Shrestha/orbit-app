import { createFileRoute } from "@tanstack/react-router";

import { GitPage } from "../orbit/git/GitPage";

export const Route = createFileRoute("/_chat/git")({
  validateSearch: (search: Record<string, unknown>): { project?: string; view?: "history" } => ({
    ...(typeof search.project === "string" && search.project ? { project: search.project.slice(0, 200) } : {}),
    ...(search.view === "history" ? { view: "history" as const } : {}),
  }),
  component: GitRoute,
});

function GitRoute() {
  const { project, view } = Route.useSearch();
  return <GitPage project={project} view={view ?? "changes"} />;
}
