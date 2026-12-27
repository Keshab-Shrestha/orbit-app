import { createFileRoute } from "@tanstack/react-router";

import { AgentsPage } from "../orbit/pages/Agents";

export const Route = createFileRoute("/_chat/orbit/agents")({
  component: AgentsPage,
});
