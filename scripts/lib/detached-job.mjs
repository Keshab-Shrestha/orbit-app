// Provider-only API. A retained ChildProcess is the authority, never a PID from a plugin.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { isAbsolute } from "node:path";

const inspect = promisify(execFile);
export function startDetached(register, file, args = [], options = {}) {
  if (
    !["darwin", "linux"].includes(process.platform) ||
    !isAbsolute(file) ||
    !Array.isArray(args) ||
    !args.every((value) => typeof value === "string")
  )
    throw Error("Expected an absolute executable and an argument list on macOS or Linux");
  // Only the provider can specify an application-specific graceful stop code.
  // These codes never turn an unsolicited failure into a successful exit.
  const stopCodes = options.stopExitCodes ?? [];
  if (!Array.isArray(stopCodes) || !stopCodes.every(n => Number.isInteger(n) && n >= 1 && n <= 255))
    throw Error("Expected stopExitCodes to contain exit codes 1 through 255");
  const gracefulStop = new Set([0, ...stopCodes]);
  let child,
    ended = false,
    stopping = false,
    generation = 0,
    pending = false;
  // No process group signals. Further independently detached helpers need their own registration.
  async function state() {
    if (ended || !child?.pid) throw Error("Detached worker is no longer available");
    const { stdout } = await inspect("/bin/ps", ["-p", String(child.pid), "-o", "stat="], {
      timeout: 500,
    });
    const status = stdout.trim();
    if (ended || !status || /^[ZX]/.test(status)) throw Error("Worker exited");
    return /^[Tt]/.test(status) ? "paused" : "running";
  }
  async function change(action) {
    generation++;
    pending = true;
    try {
      const current = await state();
      if (
        ended ||
        (action === "pause" && current !== "running") ||
        (action === "resume" && current !== "paused")
      )
        throw Error("Refresh detached worker state");
      const stop = action === "stop";
      if (!child.kill(stop ? "SIGTERM" : action === "pause" ? "SIGSTOP" : "SIGCONT"))
        throw Error("Worker unavailable");
      if (stop) {
        stopping = true;
        if (current === "paused") child.kill("SIGCONT");
      }
      const until = Date.now() + 1500;
      while (Date.now() < until) {
        await delay(40);
        if (stop ? ended : (await state()) === (action === "pause" ? "paused" : "running")) return;
      }
      throw Error("Detached worker did not confirm the change");
    } finally {
      pending = false;
    }
  }
  const job = register(
    { pause: () => change("pause"), resume: () => change("resume"), stop: () => change("stop") },
    true,
    { label: options.label, parent: options.parent },
  );
  try {
    child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? {},
      detached: true,
      stdio: "ignore",
      shell: false,
    });
  } catch (error) {
    job.finish("failed");
    throw error;
  }
  let sampling = false;
  const timer = setInterval(async () => {
    if (pending || sampling || ended) return;
    sampling = true;
    const sample = generation;
    try {
      const observed = await state();
      if (generation === sample && !pending && !ended) job.observe(observed);
    } catch {
      if (generation === sample && !pending && !ended) job.unavailable();
    } finally {
      sampling = false;
    }
  }, 2000);
  function finish(status) {
    ended = true;
    clearInterval(timer);
    job.finish(status);
  }
  child.once("error", () => {
    if (!child.pid) finish("failed");
    else job.unavailable();
  });
  child.once("exit", (code, signal) =>
    finish(
      stopping && (signal === "SIGTERM" || gracefulStop.has(code))
        ? "stopped"
        : code === 0
          ? "completed"
          : "failed",
    ),
  );
  return { id: job.id, progress: job.progress };
}
