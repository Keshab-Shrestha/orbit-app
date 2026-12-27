import {
  ORBIT_PROJECT_FILE_NAME,
  type EnvironmentId,
  type OrbitProjectFile,
  type OrbitProjectFileScript,
} from "@orbit/contracts";
import { parseOrbitProjectFile } from "@orbit/shared/orbitProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<OrbitProjectFileScript> = [];

export interface OrbitProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: OrbitProjectFile | null;
  scripts: ReadonlyArray<OrbitProjectFileScript>;
}

export function useOrbitProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): OrbitProjectFileState {
  const query = useProjectFileQuery(environmentId, cwd ?? "", ORBIT_PROJECT_FILE_NAME, cwd !== null);
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
    } as const;
  }
  const file = parseOrbitProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS } as const;
}

export function useOrbitProjectFileScripts(
  environmentId: EnvironmentId,
  cwd: string | null,
): ReadonlyArray<OrbitProjectFileScript> {
  return useOrbitProjectFileState(environmentId, cwd).scripts;
}
