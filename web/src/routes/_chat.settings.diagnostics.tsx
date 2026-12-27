import { createFileRoute } from "@tanstack/react-router";

// Merged into /settings/maintenance; the settings route redirects old links (ADR-016).
export const Route = createFileRoute("/_chat/settings/diagnostics")({});
