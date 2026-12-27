import { useState } from "react";
import { AuthOrchestrationOperateScope } from "@orbit/contracts";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { RelatedMethods } from "./Experience";
export function SharedMemory({ query }: { query: string }) {
  const environment = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(environment, AuthOrchestrationOperateScope);
  const projects = useProjects().filter((p) => p.environmentId === environment);
  const [project, select] = useState("");
  if (!allowed || !environment || projects.length < 2) return null;
  return (
    <details className="space-y-2 text-xs">
      <summary className="cursor-pointer text-muted-foreground">Shared project methods</summary>
      <select
        aria-label="Methods available to project"
        className="mt-1 block w-full rounded-md border border-border bg-background/60 px-2 py-1.5 text-sm text-foreground"
        value={project}
        onChange={(e) => select(e.target.value)}
      >
        <option value="">Choose a destination project</option>
        {projects.map((p) => (
          <option value={p.id} key={p.id}>
            {p.title}
          </option>
        ))}
      </select>
      {projects.some((p) => p.id === project) && (
        <RelatedMethods key={project} environment={environment} project={project} query={query} />
      )}
    </details>
  );
}
