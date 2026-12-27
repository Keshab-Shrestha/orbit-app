import { ORBIT_PROJECT_FILE_NAME, type EnvironmentId, type OrbitProjectFile } from "@orbit/contracts";
import { parseOrbitProjectFile } from "@orbit/shared/orbitProjectFile";
import { executeAtomQuery } from "@orbit/client-runtime/state/runtime";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

export async function readOrbitProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): Promise<OrbitProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, ORBIT_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false },
  );
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    ORBIT_PROJECT_FILE_NAME,
    result._tag === "Success" ? result.value : null,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseOrbitProjectFile(data.contents);
}
