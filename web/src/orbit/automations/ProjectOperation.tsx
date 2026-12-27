import { usePrimaryEnvironmentId } from "../../state/environments";
import { useOperations } from "./operationFeed";
import { OperationLink } from "./OperationProgress";

export function ProjectOperation({
  project,
  decisionsOnly = false,
}: {
  project: string;
  decisionsOnly?: boolean;
}) {
  const env = usePrimaryEnvironmentId();
  const { rows } = useOperations(!!env);
  const row = rows.find(
    (r) =>
      JSON.stringify([env, r.project]) === project && ((!r.end && !decisionsOnly) || r.attention),
  );
  return row ? (
    <div className="p-2">
      <OperationLink row={row} />
    </div>
  ) : null;
}
