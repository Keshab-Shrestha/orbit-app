import { createFileRoute } from "@tanstack/react-router";

import { WorkspacePage } from "../orbit/pages/Workspace";

export const Route = createFileRoute("/_chat/orbit/workspace")({
  validateSearch: (search: Record<string, unknown>): { manage?: boolean; git?: string } => ({
    ...(search.manage === true ? { manage: true } : {}),
    ...(typeof search.git === "string" ? { git: search.git } : {}),
  }),
  component: WorkspaceRoute,
});

function WorkspaceRoute() {
  const { manage, git } = Route.useSearch();
  return (
    <WorkspacePage key={manage ? "manage" : (git ?? "workspace")} manage={!!manage} git={git} />
  );
}
