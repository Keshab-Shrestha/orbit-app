import {useWorkSync} from "./workSync";
import type { EnvironmentId, Goal } from "@orbit/contracts";
import { useMemo } from "react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

// ADR-134 (G3). The goals of the Board, from the sidecar. The atom refreshes by itself. Without a sidecar (the browser mock) there are none.

const NO_GOALS: ReadonlyArray<Goal> = [];

export function useGoals(scope?: EnvironmentId): { readonly goals: ReadonlyArray<Goal>; readonly refresh: () => void } {
  const primaryId = usePrimaryEnvironmentId();
  const environmentId = scope ?? primaryId;
  useWorkSync(environmentId,false);
  const query = useEnvironmentQuery(environmentId === null ? null : serverEnvironment.goals({ environmentId, input: {} }));
  const list = query.data?.goals;
  return useMemo(() => ({ goals: list ?? NO_GOALS, refresh: query.refresh }), [list, query.refresh]);
}
