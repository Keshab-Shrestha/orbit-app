import { Link } from "@tanstack/react-router";
import { useVoiceActions } from "../voice/voiceActions";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useCallback, useState } from "react";
import { useOrbitQuery, type OrbitApi } from "../api";
import { GitHistory } from "./GitHistory";
import { QueryView, SelectBox } from "./controls";

function History({ id }: { id: string }) {
  const load = useCallback((api: OrbitApi) => api.workspace.get(id), [id]);
  const query = useOrbitQuery(["projects"], load);
  return (
    <QueryView query={query} what="Git history">
      {(workspace) => <GitHistory log={workspace.log} />}
    </QueryView>
  );
}

const loadProjects = (api: OrbitApi) => api.projects.list();
interface HistoryScope {
  preferred: string | undefined;
  root?: string | undefined;
  onProject?: (path: string | null) => void;
}
function HistoryPicker({ preferred, root, onProject }: HistoryScope) {
  const query = useOrbitQuery(["projects"], loadProjects);
  const [choice, setChoice] = useState(preferred);
  const choose = (id: string) => {
    setChoice(id);
    const project = query.data?.find((p) => p.id === id);
    onProject?.(project?.path ?? null);
  };
  useVoiceActions(
    (query.data ?? [])
      .filter((p) => !p.archived && !p.missing)
      .map((p) => ({
        phrases: ["show history for " + p.name],
        run: () => {
          choose(p.id);
          return "Git history for " + p.name;
        },
      })),
  );
  return (
    <QueryView query={query} what="projects">
      {(projects) => {
        const available = projects.filter((p) => !p.archived && !p.missing);
        const selected = available.find((p) => (choice ? p.id === choice : p.path === root));
        return (
          <div className="flex flex-col gap-3 py-3">
            <SelectBox
              aria-label="Git history project"
              value={selected?.id ?? ""}
              onChange={(event) => choose(event.target.value)}
            >
              <option value="">Choose a project</option>
              {available.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.path}
                </option>
              ))}
            </SelectBox>
            {selected && (
              <>
                <Link
                  className="self-start text-sm text-primary"
                  to="/orbit/workspace"
                  search={{ git: selected.id }}
                >
                  Open project in Workspace
                </Link>
                <History key={selected.id} id={selected.id} />
              </>
            )}
          </div>
        );
      }}
    </QueryView>
  );
}

export function ProjectHistory(scope: HistoryScope) {
  const [open, setOpen] = useState(false);
  useVoiceActions([
    {
      phrases: ["show git history", "open git history"],
      run: () => {
        setOpen(true);
        return "Git history by project";
      },
    },
  ]);
  return (
    <details
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) scope.onProject?.(null);
      }}
      className="mb-2 border-b py-2"
    >
      <summary className="cursor-pointer font-medium">Git history by project</summary>
      {open && <HistoryPicker key={scope.root ?? scope.preferred} {...scope} />}
    </details>
  );
}

export function ThreadHistory({
  environmentId,
  projectId,
}: {
  environmentId: string;
  projectId: string;
}) {
  const primary = usePrimaryEnvironmentId();
  const [open, setOpen] = useState(false);
  if (environmentId !== primary) return null;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="px-2 py-1.5">
      <summary className="cursor-pointer text-sm">Project history</summary>
      {open && <History key={projectId} id={projectId} />}
    </details>
  );
}
