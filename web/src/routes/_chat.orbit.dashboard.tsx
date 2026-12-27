import { createFileRoute } from "@tanstack/react-router";

import { DashboardPage } from "../orbit/pages/Dashboard";

export const Route = createFileRoute("/_chat/orbit/dashboard")({
  component: DashboardPage,
});
