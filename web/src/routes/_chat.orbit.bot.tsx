import { createFileRoute } from "@tanstack/react-router";

import { BotPage } from "../orbit/bots/BotPage";

export const Route = createFileRoute("/_chat/orbit/bot")({
  validateSearch: (search: Record<string, unknown>): { project?: string } => ({
    ...(typeof search.project === "string" ? { project: search.project } : {}),
  }),
  component: BotRoute,
});

function BotRoute() {
  const { project } = Route.useSearch();
  return <BotPage key={project ?? "bot"} project={project} />;
}
