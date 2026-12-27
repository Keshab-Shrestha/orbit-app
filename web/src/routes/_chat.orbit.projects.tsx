import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/orbit/projects")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/workspace", search: { manage: true }, replace: true });
  },
});
