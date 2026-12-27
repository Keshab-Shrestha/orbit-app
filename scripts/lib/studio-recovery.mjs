// Supervises only an isolated web UI. The running engine and profile stay in place.
// The application cannot choose a build path or initiate an install.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export function seal(dir, label) {
  const file = join(dir, "index.html");
  const html = readFileSync(file, "utf8");
  if (!html.includes("</head>")) throw Error("Missing startup document.");
  writeFileSync(
    file,
    html.replace("</head>", '<meta name="orbit-studio-build" content="' + label + '"></head>'),
  );
  return { dir, label, ...digest(dir) };
}
function digest(dir) {
  const hash = createHash("sha256");
  let total = 0;
  for (const path of readdirSync(dir, { recursive: true }).sort()) {
    const file = join(dir, path),
      stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || (total += stat.size) > 180 * 1024 * 1024)
      throw Error("Invalid preview output.");
    hash
      .update(path)
      .update("\0")
      .update(createHash("sha256").update(readFileSync(file)).digest());
  }
  return { id: hash.digest("hex"), total };
}
export function pointTo(server, build) {
  if (digest(build.dir).id !== build.id) throw Error("Build changed. Refusing to open.");
  const target = join(server, "dist/client");
  symlinkSync(build.dir, target + ".next", "dir");
  renameSync(target + ".next", target);
}
export async function supervise({
  shell,
  dir,
  env,
  engine,
  baseline,
  candidate,
  activate,
  approval,
}) {
  const ready = join(env.ORBIT_HOME, "studio-rendered");
  const restore = join(env.ORBIT_HOME, "studio-restore");
  function matches(path) {
    try {
      return readFileSync(path, "utf8") === current.label;
    } catch {
      return false;
    }
  }
  const input = createInterface({ input: process.stdin, terminal: false });
  let current,
    child,
    requested,
    healthy = false,
    quitting = false;
  let escalation;
  function terminate() {
    const target = child;
    if (!target || escalation) return;
    target.kill("SIGTERM");
    escalation = setTimeout(() => {
      if (target.exitCode === null && target.signalCode === null) target.kill("SIGKILL");
    }, 3000);
  }
  function request(next) {
    if (quitting || requested || !child) return;
    requested = next;
    terminate();
  }
  const stop = () => {
    quitting = true;
    terminate();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  engine.once("exit", stop);
  input.on("line", (line) => {
    const cmd = line.trim();
    if (cmd === "quit") stop();
    else if (cmd === "restore" && current === candidate) request(baseline);
    else if (healthy && current === baseline && cmd === "preview " + approval.slice(0, 12))
      request(candidate);
    else console.log("No change. Use the command shown for the current build.");
  });
  try {
    current = baseline;
    while (!quitting) {
      requested = null;
      healthy = false;
      try {
        activate(current);
      } catch (error) {
        if (current === baseline) throw error;
        console.warn("Preview failed integrity review. Returning to baseline.", error.message);
        current = baseline;
        continue;
      }
      rmSync(restore, { force: true });
      rmSync(ready, { force: true });
      console.log("Opening", current.label, current.id);
      child = spawn(shell, ["--workspace"], { cwd: dir, env, stdio: "ignore" });
      const start = Date.now();
      let timeout = false;
      const timer = setInterval(() => {
        if (quitting || requested || timeout) return;
        if (healthy) {
          if (current === candidate && matches(restore)) request(baseline);
          return;
        }
        if (matches(ready)) {
          healthy = true;
          console.log(
            "Rendered",
            current.label,
            current === candidate
              ? "· enter restore to return to baseline"
              : "· enter preview " + approval.slice(0, 12) + " to try the candidate",
          );
        } else if (Date.now() - start > 30000 && !timeout) {
          timeout = true;
          console.warn("No rendered workspace after 30 seconds.");
          terminate();
        }
      }, 200);
      const code = await new Promise((resolve) => {
        child.once("error", () => resolve(1));
        child.once("close", resolve);
      });
      clearInterval(timer);
      clearTimeout(escalation);
      escalation = undefined;
      child = null;
      if (quitting) break;
      if (requested) {
        current = requested;
        continue;
      }
      if (!healthy || code !== 0) {
        if (current === baseline) throw Error("Baseline unavailable. No further launch attempts.");
        console.warn("Candidate failed. Restoring the verified baseline on the same engine.");
        current = baseline;
        continue;
      }
      break;
    }
  } finally {
    input.close();
    process.stdin.pause();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    engine.off("exit", stop);
  }
}
