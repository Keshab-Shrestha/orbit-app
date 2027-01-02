import { createFileRoute, redirect } from "@tanstack/react-router";

/** The Activity page is gone. Old links open Home. */
export const Route = createFileRoute("/_chat/orbit/fleet")({
  beforeLoad: () => {
    throw redirect({ to: "/orbit/dashboard", replace: true });
  },
});
