// @effect-diagnostics nodeBuiltinImport:off - one small child process: `caffeinate` (ADR-105).
import { spawn } from "node:child_process";

// ADR-105. `caffeinate -i -w <pid>` stops the idle sleep of the Mac while the sidecar runs. It ends by itself when the sidecar
// ends, and the inbox ends it on Pause, Stop and the close of the scope. macOS only. A missing binary calls `onMissing`.

export const KEEP_AWAKE_MISSING = "Keep awake is not available.";

export interface KeepAwakeHandle {
  readonly stop: () => void;
}

export type KeepAwakeSpawner = (pid: number, onMissing: () => void) => KeepAwakeHandle;

export const spawnCaffeinate: KeepAwakeSpawner = (pid, onMissing) => {
  if (process.platform !== "darwin") {
    onMissing();
    return { stop: () => undefined };
  }
  const child = spawn("caffeinate", ["-i", "-w", String(pid)], { stdio: "ignore" });
  child.on("error", onMissing);
  child.unref();
  return { stop: () => void child.kill() };
};
