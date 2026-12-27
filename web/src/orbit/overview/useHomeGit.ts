import { useOrbitQuery, type GitActivity, type OrbitApi, type OrbitArea, type OrbitQuery } from "../api";

/** Git is slow after idle, so it loads on its own and only a project change reloads it (not agents, tasks, memory...). */
export const HOME_GIT_AREAS: ReadonlyArray<OrbitArea> = ["dashboard", "projects"];

/** The git activity, or `null` when git is not connected. */
export async function loadHomeGit(api: OrbitApi): Promise<GitActivity | null> {
  const status = await api.dashboard.status();
  return status.git ? api.dashboard.git() : null;
}

export type HomeGit = OrbitQuery<GitActivity | null>;

export function useHomeGit(): HomeGit {
  return useOrbitQuery(HOME_GIT_AREAS, loadHomeGit);
}
