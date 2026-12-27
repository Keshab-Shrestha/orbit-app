import { useState } from "react";
import { ProjectContinuity } from "../../components/chat/ProjectContinuity";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";

export function ProjectMemories() {
  const environment = usePrimaryEnvironmentId();
  const projects = useProjects().filter((p) => p.environmentId === environment);
  const [project, setProject] = useState("");
  if (!environment || !projects.length) return null;
  const selected = projects.find((p) => p.id === project);
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      <label className="grid gap-1">
        Project memories
        <select
          className="min-w-0 truncate"
          value={selected?.id ?? ""}
          onChange={(event) => setProject(event.target.value)}
        >
          <option value="">Choose a local project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <ProjectContinuity
          key={selected.id}
          project={selected.id}
          thread={undefined}
          environment={environment}
        />
      )}
    </div>
  );
}
