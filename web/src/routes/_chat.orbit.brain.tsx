import { createFileRoute, redirect } from "@tanstack/react-router";

/** Old route of the Brain page. Kept so old links work (ADR-014). */
export const Route = createFileRoute("/_chat/orbit/brain")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/memory", search: { tab: "brain" }, replace: true });
  },
});
