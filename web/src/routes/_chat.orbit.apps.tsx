import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/orbit/apps")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/library", search: { tab: "artifacts" }, replace: true });
  },
});
