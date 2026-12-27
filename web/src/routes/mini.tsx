import { createFileRoute } from "@tanstack/react-router";

import { MiniBar } from "../orbit/mini/MiniBar";

// ADR-107. Loaded by the `mini` window of the desktop app. It shows no sidebar and no chat shell.
export const Route = createFileRoute("/mini")({
  component: MiniBar,
});
