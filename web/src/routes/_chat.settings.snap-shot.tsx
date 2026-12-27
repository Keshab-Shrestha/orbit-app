import { createFileRoute } from "@tanstack/react-router";

// Merged into /settings/keybindings; the settings route redirects old links (ADR-016).
export const Route = createFileRoute("/_chat/settings/snap-shot")({});
