import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const smoke = process.argv[2] === "--smoke";
const home = smoke
  ? await mkdtemp(join(tmpdir(), "orbit-web-check-"))
  : resolve(process.env.ORBIT_WEB_HOME || join(homedir(), ".orbit-web"));
const target = resolve(root, process.env.CARGO_TARGET_DIR || "core/target");
const binary = join(target, "debug", process.platform === "win32" ? "orbit-proxy.exe" : "orbit-proxy");
await mkdir(home, { recursive: true, mode: 0o700 });

async function check(link) {
  const { origin } = new URL(link);
  const get = (path, cookie) => fetch(origin + path, {
    headers: cookie ? { cookie } : {},
    signal: AbortSignal.timeout(15000),
    redirect: "manual",
  });
  assert.equal((await get("/orbit/api/agents")).status, 401);
  const response = await get(link.slice(origin.length));
  assert.equal(response.status, 303);
  const cookie = response.headers.getSetCookie().map(v => v.split(";")[0]).join("; ");
  assert.ok(cookie);
  assert.equal((await get(link.slice(origin.length))).status, 403);
  const index = await get("/", cookie);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /<title>[^<]*Orbit/i);
  const health = await get("/orbit/api/health", cookie);
  assert.equal((await health.json()).store, "ready");
  const agents = await get("/orbit/api/agents", cookie);
  assert.equal(agents.status, 200);
  assert.ok(Array.isArray((await agents.json()).items));
  const created = await fetch(origin + "/orbit/api/agents", {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Fixture", role: "Local build check", soul: "Check the fixture." }),
    signal: AbortSignal.timeout(15000),
    redirect: "manual",
  });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.ok(id);
  const refreshed = await get("/orbit/api/agents", cookie);
  assert.ok((await refreshed.json()).items.some(agent => agent.id === id && agent.name === "Fixture"));
  console.log("Orbit local web passed · sign-in, replay refusal, store and agent creation");
}

const child = spawn(binary, ["--local-web"], {
  cwd: root,
  stdio: ["pipe", "pipe", "inherit"],
  env: {
    ...process.env,
    ...(smoke ? { HOME: home, USERPROFILE: home, ORBIT_TELEMETRY_ENABLED: "false" } : {}),
    ORBIT_DATA_DIR: home,
    ORBIT_WEB_HOME: home,
    ORBIT_WEB_NODE: process.execPath,
  },
});
const stop = () => { if (child.stdin.writable) child.stdin.end("\n"); };
child.stdin.on("error", e => { if (e.code !== "EPIPE") throw e; });
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
const exited = once(child, "close");
const lines = createInterface({ input: child.stdout });
try {
  const ready = new Promise((resolve, reject) => {
    lines.once("line", resolve);
    lines.once("close", () => reject(new Error("Orbit closed before startup")));
  });
  const link = await Promise.race([ready, exited.then(() => { throw new Error("Host exited early"); })]);
  if (!/^http:\/\/127\.0\.0\.1:\d+\/__orbit\/enter\?n=[0-9a-f]{64}$/.test(link)) {
    throw new Error("Invalid local sign-in response");
  }
  if (smoke) {
    await check(link);
  } else {
    console.log("Open this private one-use link within 60 seconds. Keep this terminal open.");
    console.log(link);
    console.log("Press Ctrl+C to stop Orbit.");
    const [code, signal] = await exited;
    if (code && signal !== "SIGINT") process.exitCode = code;
  }
} finally {
  stop();
  await exited;
  if (smoke) await rm(home, { recursive: true, force: true });
}
