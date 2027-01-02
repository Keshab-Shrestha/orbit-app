// @effect-diagnostics nodeBuiltinImport:off -- The platform and the program path are needed before any service starts.
// What the desktop service can rely on. Mac, Windows and Linux run the same features. Only the readings in MacResources.ts need a Mac.
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/** The Orbit app or the local web version started this service, for one owner on this computer. */
export const desktopHost = process.env.ORBIT_MODE === "desktop" && !!process.env.ORBIT_HOME;

/** How a message names this computer. */
export const thisComputer = process.platform === "darwin" ? "this Mac" : "this computer";

/**
 * The program to start. Windows looks in the current folder first, and that folder can be a project with a planted git.exe.
 * So the full path comes from PATH there. An unknown program gives a path that does not exist, and the start fails.
 */
export function programPath(name: string): string {
  if (process.platform !== "win32") return name;
  for (const folder of (process.env.PATH ?? "").split(";")) {
    const file = join(folder, `${name}.exe`);
    if (isAbsolute(folder) && existsSync(file)) return file;
  }
  return join(dirname(process.execPath), `${name}.exe`);
}

export const gitPath = (): string => (process.platform === "darwin" ? "/usr/bin/git" : programPath("git"));
