import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old route of this page. Kept so old links work (ADR-015). */
export const Route = createFileRoute("/_chat/orbit/backup")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/providers", search: { tab: "backup" }, replace: true });
  },
});
