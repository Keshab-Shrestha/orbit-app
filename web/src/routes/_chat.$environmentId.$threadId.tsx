import { createFileRoute } from "@tanstack/react-router";

// The _chat layout owns ChatView so draft promotion keeps it mounted.
export const Route = createFileRoute("/_chat/$environmentId/$threadId")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.run === "string" && search.run ? { run: search.run } : {}),
  }),
  component: () => null,
});
