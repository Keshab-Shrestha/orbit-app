import { createFileRoute, redirect } from "@tanstack/react-router";

/** Schedules left Settings. They live on the Automations page (ADR-016). */
export const Route = createFileRoute("/_chat/settings/scheduled-tasks")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/automations", search: { tab: "schedules" }, replace: true });
  },
});
