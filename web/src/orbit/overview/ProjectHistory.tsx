import { usePrimaryEnvironmentId } from "~/state/environments";
import { useCallback, useState } from "react";
import { useOrbitQuery, type OrbitApi } from "../api";
import { GitHistory, useGitHistoryVoice } from "./GitHistory";
import { QueryView } from "./controls";

function History({ id }: { id: string }) {
  const load = useCallback((api: OrbitApi) => api.workspace.get(id), [id]);
  const query = useOrbitQuery(["projects"], load);
  useGitHistoryVoice(query.data?.log);
  return (
    <QueryView query={query} what="Git history">
      {(workspace) => <GitHistory log={workspace.log} />}
    </QueryView>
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
