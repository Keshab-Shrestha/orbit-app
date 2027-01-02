// Orbit in a browser tab, from source. An edit in web/src shows at once. An edit in sidecar/src or packages/ needs a
// restart of this command. The data is in ./data, so the installed Orbit app and ~/.orbit stay as they are.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const port = process.env.PORT ?? "5733";
const data = join(root, "data");
const backendBinary = join(root, "core/target/debug/examples/fixture_rig");
await mkdir(data, { recursive: true, mode: 0o700 });

if (!existsSync(backendBinary)) {
  console.log("Building the Orbit service. This occurs one time and takes some minutes.");
  const build = spawn("cargo", ["build", "--locked", "--manifest-path", "core/Cargo.toml", "-p", "orbit-proxy", "--example", "fixture_rig"], { cwd: root, stdio: "inherit" });
  const [code] = await once(build, "close");
  if (code !== 0) process.exit(code ?? 1);
}

const children = new Set();
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  // The page server runs below a wrapper that does not pass the signal on. The service stops its own parts.
  for (const child of children) {
    if (child === backend) child.kill("SIGINT");
    else process.kill(-child.pid, "SIGTERM");
  }
}
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
process.on("SIGHUP", () => stop());

function start(name, command, args, options) {
  // Each part gets its own process group, so Ctrl+C reaches it one time, from `stop`.
  const child = spawn(command, args, { cwd: root, detached: true, ...options });
  children.add(child);
  child.on("error", (error) => { console.error(`${name}: ${error.message}`); stop(1); });
  child.on("close", (code) => {
    children.delete(child);
    if (!stopping) { console.error(`${name} stopped (code ${code}).`); stop(1); }
  });
  return child;
}

// Chats without a project work here. The data folder is inside this checkout, so it cannot hold them.
const scratchHome = process.env.ORBIT_SCRATCH_HOME ?? join(homedir(), ".orbit-web");
await mkdir(join(scratchHome, "scratch"), { recursive: true, mode: 0o700 });

const backend = start("Orbit service", backendBinary, [data, join(root, "sidecar"), process.execPath], {
  stdio: ["ignore", "pipe", "inherit"],
  env: { ...process.env, ORBIT_DATA_DIR: data, ORBIT_SCRATCH_HOME: scratchHome, ORBIT_TELEMETRY_ENABLED: "false" },
});
const lines = createInterface({ input: backend.stdout });
let address, enter;
for await (const line of lines) {
  if (line.startsWith("URL ")) address = new URL(line.slice(4).trim());
  if (line.startsWith("ENTER ")) { enter = new URL(line.slice(6).trim()); break; }
}
if (address && enter && !stopping) {
  start("Page server", join(root, "web/node_modules/.bin/vp"), ["dev"], {
    cwd: join(root, "web"),
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      // Node refuses a request with more than 16 KB of headers. A browser with many old sign-in cookies passes that, and it
      // must still get a page, because the page load deletes them (web/vite/staleSessionCookies.ts).
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-http-header-size=262144`.trim(),
      PORT: port, ORBIT_PORT: address.port, ORBIT_SINGLE_ORIGIN_DEV: "1", ORBIT_DEV_BACKEND: "1", ORBIT_API: "live",
    },
  });
  const origin = `http://localhost:${port}`;
  const link = origin + enter.pathname + enter.search;
  while (!stopping && !(await fetch(origin, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false))) {
    await new Promise((done) => setTimeout(done, 200));
  }
  if (!stopping) {
    console.log(`\nOrbit web is ready: ${origin}`);
    console.log(`First sign-in in another browser (one use, 60 seconds): ${link}`);
    console.log("Press Ctrl+C to stop.\n");
    if (process.env.ORBIT_WEB_OPEN !== "0") spawn("open", [link], { stdio: "ignore" });
  }
}
