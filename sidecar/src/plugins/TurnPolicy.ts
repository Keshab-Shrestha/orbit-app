// @effect-diagnostics nodeBuiltinImport:off -- Read the durable local admission marker at turn start.
import { statSync } from "node:fs";
import { join } from "node:path";
type Driver = "codex" | "opencode";
export const marker = (dir: string, driver: Driver) => join(dir, "paused-turns-" + driver);
export function turnStartsPaused(dir: string, instance: string) {
  if (instance !== "codex" && instance !== "opencode") return false;
  try {
    return !!statSync(marker(dir, instance), { throwIfNoEntry: false });
  } catch {
    return true;
  }
}
