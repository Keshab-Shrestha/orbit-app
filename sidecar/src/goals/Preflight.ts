// @effect-diagnostics nodeBuiltinImport:off -- Read desktop workspace metadata and executable permissions without launching a command.
import { access, stat, statfs } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { GoalPortion } from "@orbit/contracts";

export async function localCheck(folder: string) {
  if (!isAbsolute(folder)) return "The project requires an absolute workspace path.";
  try {
    if (!(await stat(folder)).isDirectory())
      return "Restore the project folder before starting the assignment.";
    await access(folder, constants.R_OK | constants.X_OK | constants.W_OK);
    const info = await statfs(folder).catch(() => null);
    if (info && info.blocks > 0 && info.bavail * info.bsize < 512 * 1024 * 1024)
      return "Low storage. Free at least 512 MiB on the project drive. Orbit will check again automatically.";
    return null;
  } catch {
    return "Workspace unavailable. Restore folder access and write permissions. Orbit will check again automatically.";
  }
}
export function requirements(brief: string) {
  const skills = new Set<string>(),
    tools = new Set<string>();
  for (const row of brief.split(/\r?\n/)) {
    const field = /^Requires? (skill|tool):\s*([a-z0-9][a-z0-9:._+-]{0,95})\s*$/i.exec(row.trim());
    if (!field) continue;
    (field[1]!.toLowerCase() === "skill" ? skills : tools).add(field[2]!);
  }
  return { skills: [...skills], tools: [...tools] };
}
export async function checkRequirements(
  brief: string,
  active: readonly { id: string; name: string }[],
  path = process.env.PATH ?? "",
) {
  const { skills, tools } = requirements(brief);
  const missing = skills.find((id) => !active.some((s) => s.id === id || s.name === id));
  if (missing)
    return (
      "Required skill " +
      missing +
      " is not active. Check this agent’s assigned skills before retrying."
    );
  if (tools.length > 12)
    return "Review the assignment. At most 12 required local tools can be checked at once.";
  const folders = path.split(delimiter).filter(isAbsolute);
  for (const tool of tools) {
    let found = false;
    for (const folder of folders) {
      const file = join(folder, tool);
      try {
        if (!(await stat(file)).isFile()) continue;
        await access(file, constants.X_OK);
        found = true;
        break;
      } catch {
        continue;
      }
    }
    if (!found)
      return (
        "Required tool " +
        tool +
        " is unavailable in Orbit’s PATH. Restore it or revise the assignment."
      );
  }
  return null;
}

export function recheckLater(p: GoalPortion, now: number) {
  const next = p.checkAfter ? Date.parse(p.checkAfter) : 0;
  return p.dispatchState === "queued" && next > now && next - now <= 60000;
}
