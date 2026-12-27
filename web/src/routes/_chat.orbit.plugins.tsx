import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old route of this page. Kept so old links work (ADR-015). */
export const Route = createFileRoute("/_chat/orbit/plugins")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/library", search: { tab: "plugins" }, replace: true });
  },
});
