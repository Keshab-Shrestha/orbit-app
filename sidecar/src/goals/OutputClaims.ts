import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

const key = (name: string) => name.normalize("NFC").toLowerCase();
export function intersects(left: readonly string[], right: readonly string[]) {
  const paths = right.map(key);
  return left.some((path) => {
    const name = key(path);
    return paths.some((v) => name === v || name.startsWith(v + "/") || v.startsWith(name + "/"));
  });
}

export const claimedByBatch = Effect.fn("outputs.batch")(function* (
  db: SqlClient.SqlClient,
  project: string,
  workspace: string | undefined,
  outputs: readonly string[],
) {
  const [table] =
    yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='mac_operations'`;
  if (!table) return false;
  const claims = yield* db<{ path: string }>`SELECT json_extract(i.value,'$.output') path
    FROM mac_operations m,json_each(m.payload,'$.items') i WHERE m.active=1
    AND (m.project=${project} OR json_extract(m.payload,'$.stamp')=${workspace ?? null})
    AND json_extract(i.value,'$.phase') IN ('working','reviewing')
    AND length(json_extract(i.value,'$.output'))>0`;
  return intersects(
    outputs,
    claims.map((c) => c.path),
  );
});
export const claimedByTeam = Effect.fn("outputs.team")(function* (
  db: SqlClient.SqlClient,
  project: string,
  workspace: string,
  path: string,
) {
  const [table] = yield* db`SELECT 1 FROM sqlite_master WHERE type='table' AND name='goals'`;
  if (!table) return false;
  const claims = yield* db<{ path: string }>`SELECT f.value path FROM goals g
    JOIN orchestration_v2_projection_threads t ON g.manager_thread_id=t.thread_id,
    json_each(g.portions) p,json_each(p.value,'$.outputs') f
    WHERE g.status='approved' AND t.archived_at IS NULL AND t.deleted_at IS NULL
    AND (t.project_id=${project} OR json_extract(p.value,'$.execution.workspace')=${workspace})
    AND json_extract(p.value,'$.dispatchState') IN ('running','needs_attention')
    AND coalesce(json_extract(p.value,'$.execution.paused'),0)=0`;
  return intersects(
    [path],
    claims.map((c) => c.path),
  );
});
