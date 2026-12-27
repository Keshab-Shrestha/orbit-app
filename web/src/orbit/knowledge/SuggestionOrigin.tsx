import { EnvironmentId, ThreadId, type SuggestionSource } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";

export function SuggestionOrigin({ source, fallback = "Source chat unavailable" }: {
  readonly source?: SuggestionSource | undefined;
  readonly fallback?: string | undefined;
}) {
  const title = source?.title || (source?.taskRunId ? "Task run" : "Source chat");
  return (
    <div className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
      <MessageSquare aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
      {source?.environmentId ? (
        <div className="min-w-0">
          <Link
            to="/$environmentId/$threadId"
            params={{ environmentId: EnvironmentId.make(source.environmentId), threadId: ThreadId.make(source.threadId) }}
            className="break-words font-medium underline underline-offset-2 hover:text-foreground"
          >
            {title}
          </Link>
          {source.taskRunId && source.title && <span className="ml-2" title={source.taskRunId}>Task run</span>}
        </div>
      ) : <span className="break-words">{source?.title || fallback}</span>}
    </div>
  );
}
