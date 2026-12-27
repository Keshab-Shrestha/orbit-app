import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// Run after building the existing fixture_rig example. No browser or desktop opens.
const root = fileURLToPath(new URL("../", import.meta.url));
const data = await realpath(await mkdtemp(join(tmpdir(), "orbit-unattended-")));
const log = join(data, "provider-launches.jsonl");
const checkout = join(data, "configured");
const otherCheckout = join(data, "other");
const provider = fileURLToPath(new URL("./fixtures/goal-provider.mjs", import.meta.url));
await Promise.all([checkout, otherCheckout, join(data, "userdata"), join(data, "codex-home")].map((dir) => mkdir(dir)));
const telegramDir = join(data, "userdata", "telegram");
await mkdir(telegramDir);
await writeFile(join(telegramDir, "config.json"), JSON.stringify({
  allowedChats: [{ chatId: "42", label: "Fixture private chat" }],
}));
await writeFile(join(telegramDir, "workflow-delivery.json"), JSON.stringify({
  config: { chatId: "42", reviewOrigin: "https://orbit.example.test", id: "fixture-destination" },
  rows: [], receipts: [],
}));
await writeFile(join(data, "userdata/settings.json"), JSON.stringify({
  providerInstances: {
    codex: { enabled: true, driver: "codex", config: {
      enabled: true, binaryPath: provider, homePath: join(data, "codex-home"),
      shadowHomePath: "", launchArgs: "", customModels: [],
    } },
  },
}));

let rig;
let exited;
async function start() {
  rig = spawn(join(process.env.CARGO_TARGET_DIR || join(root, "core/target"), "debug/examples/fixture_rig"), [data, join(root, "sidecar"), process.execPath], {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ORBIT_TELEMETRY_ENABLED: "false", ORBIT_FIXTURE_WORKFLOW_LOG: log },
  });
  exited = once(rig, "exit");
  const ready = Promise.withResolvers();
  createInterface({ input: rig.stdout }).on("line", (line) => {
    if (line.startsWith("ENTER ")) ready.resolve(line.slice(6).trim());
  });
  const enter = await Promise.race([
    ready.promise,
    exited.then(([code, signal]) => { throw new Error(`Fixture exited: ${code ?? signal}`); }),
    delay(30_000, undefined, { ref: false }).then(() => { throw new Error("Fixture startup timed out."); }),
  ]);
  const origin = new URL(enter).origin;
  const session = await fetch(enter, { redirect: "manual" });
  assert.equal(session.status, 303);
  const cookie = session.headers.getSetCookie().map((entry) => entry.split(";")[0]).join("; ");
  assert.ok(cookie);
  return async (path, body, expected = body === undefined ? 200 : 201) => {
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    assert.ok(expected === null ? [202, 409].includes(response.status) : response.status === expected,
      `${path}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  };
}

async function stop() {
  if (!rig || rig.exitCode !== null || rig.signalCode !== null) return;
  rig.kill("SIGINT");
  await exited;
}

async function eventually(read, label) {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const value = await read();
    if (value) return value;
    await delay(125);
  }
  throw new Error(`Timed out waiting for ${label} in ${data}`);
}

const providerStarts = async () => {
  const text = await readFile(log, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  return text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
};

const projection = (sql) => {
  const db = new DatabaseSync(join(data, "userdata/statev2.sqlite"), { readOnly: true, timeout: 1_000 });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

function seedScheduleCursor(id, at) {
  const db = new DatabaseSync(join(data, "orbit.sqlite"), { timeout: 1_000 });
  try {
    db.prepare("UPDATE workflows SET schedule_checked_at = ? WHERE id = ?").run(at, id);
  } finally {
    db.close();
  }
}

try {
  let api = await start();
  const projectId = randomUUID();
  for (const [id, workspaceRoot] of [[randomUUID(), otherCheckout], [projectId, checkout]]) {
    await api("/api/projects/mutate", {
      type: "project.create", commandId: randomUUID(), projectId: id, title: workspaceRoot,
      workspaceRoot,
    }, 200);
    await api("/api/projects/mutate", {
      type: "project.update", commandId: randomUUID(), projectId: id,
      defaultModelSelection: { instanceId: "codex", model: "gpt-5" },
    }, 200);
  }
  const agent = await api("/orbit/api/agents", { name: "Workflow fixture", role: "Runs fixture steps" });
  const unbound = await api("/orbit/api/workflows", {
    name: "Unbound fixture", trigger: { kind: "manual" },
    steps: [{ id: "first", agentId: agent.id, prompt: "An unbound workflow cannot launch." }],
  });
  const refused = await api(`/orbit/api/workflows/${unbound.id}/run`, {}, 400);
  assert.equal(refused.error.code, "invalid_input");
  // Use a one-off occurrence in the current UTC minute so a restart can encounter the same due slot.
  const slot = new Date().toISOString();
  const workflow = await api("/orbit/api/workflows", {
    name: "Unattended fixture", projectId,
    trigger: { kind: "schedule", every: `Once on ${slot.slice(0, 10)} at ${slot.slice(11, 16)} (UTC)` },
    steps: [
      { id: "first", agentId: agent.id, prompt: "Orbit unattended fixture step one" },
      { id: "second", agentId: agent.id, prompt: "Orbit unattended fixture step two" },
    ],
  });
  seedScheduleCursor(workflow.id, Date.parse(slot.slice(0, 16) + ":00Z") - 1);
  await eventually(() => projection(`
    SELECT r.run_id FROM orchestration_v2_projection_runs r
    JOIN task_runs t ON t.thread_id = r.thread_id WHERE r.status = 'completed' AND t.project_id = '${projectId}'
  `).length === 1, "first completed step");
  const active = (await api(`/orbit/api/workflows/${workflow.id}/history`)).items[0];
  assert.equal(active.result, "active");
  assert.deepEqual((await providerStarts()).map((row) => row.step), [1]);

  await stop();
  api = await start();
  const finished = await eventually(async () => {
    const { items } = await api(`/orbit/api/workflows/${workflow.id}/history`);
    assert.ok(items.length <= 1, "a second run was queued for the same scheduled occurrence");
    if (items[0]?.result === "failed") throw new Error(JSON.stringify(items[0]));
    return items[0]?.result === "ok" && items[0];
  }, "workflow completion after restart");
  assert.equal(finished.id, active.id);
  assert.equal(finished.taskId, active.taskId);
  await delay(5_500);
  const starts = await providerStarts();
  assert.deepEqual(starts.map((row) => [row.step, row.checkout]), [[1, checkout], [2, checkout]]);
  assert.match(starts[1].input, /Verified first-step fixture evidence/);
  assert.equal(projection("SELECT * FROM task_runs").length, 2);
  const notice = await eventually(async () => {
    const queue = JSON.parse(await readFile(join(telegramDir, "workflow-delivery.json"), "utf8"));
    return queue.rows.find((row) => row.id.includes(":review:"));
  }, "Telegram result queued by the real workflow runner");
  const terminal = projection("SELECT id, thread_id FROM task_runs ORDER BY started_at DESC LIMIT 1")[0];
  const environmentId = (await readFile(join(data, "userdata", "environment-id"), "utf8")).trim();
  const link = new URL(notice.link);
  assert.equal(link.origin, "https://orbit.example.test");
  assert.equal(link.pathname, `/${encodeURIComponent(environmentId)}/${encodeURIComponent(terminal.thread_id)}`);
  assert.equal(link.searchParams.get("run"), terminal.id);
  assert.equal(notice.chatId, "42");
  assert.match(notice.body, /Completed second-step fixture review/);
  assert.ok(notice.body.includes(checkout));
  assert.equal(notice.status, "queued");
  console.log("Unattended workflow passed: both steps ran once on the configured checkout, with a process restart between them.");
  console.log("The workflow queued one Telegram result for the terminal step’s exact machine, chat and checkout.");
  const manual = await api("/orbit/api/workflows", {
    name: "Manual fixture", projectId, trigger: { kind: "manual" },
    steps: workflow.steps,
  });
  const manualUrl = `/orbit/api/workflows/${manual.id}`;
  const competing = await Promise.all([api(manualUrl + "/run", {}, null), api(manualUrl + "/run", {}, null)]);
  assert.equal(competing.filter((response) => response.result === "active").length, 1);
  assert.equal(competing.filter((response) => response.error?.code === "workflow_active").length, 1);
  await eventually(async () => (await api(manualUrl + "/history")).items[0]?.result === "ok", "manual run");
  assert.deepEqual((await providerStarts()).map((row) => [row.step, row.checkout]), [
    [1, checkout], [2, checkout], [1, checkout], [2, checkout],
  ]);
  console.log("Manual workflow passed: one accepted launch, duplicate rejected, both steps finished without a window.");

  const expiredSlot = new Date(Date.now() - 20 * 60_000).toISOString();
  const missed = await api("/orbit/api/workflows", {
    name: "Missed fixture", projectId,
    trigger: { kind: "schedule", every: `Once on ${expiredSlot.slice(0, 10)} at ${expiredSlot.slice(11, 16)} (UTC)` },
    steps: workflow.steps,
  });
  await stop();
  seedScheduleCursor(missed.id, Date.parse(expiredSlot.slice(0, 16) + ":00Z") - 1);
  api = await start();
  const entry = await eventually(async () => (await api(`/orbit/api/workflows/${missed.id}/history`)).items[0],
    "missed occurrence after restart");
  assert.equal(entry.result, "skipped");
  assert.match(entry.error, /owning machine.*five-minute window/);
  assert.equal(entry.taskId, undefined);
  assert.equal((await providerStarts()).length, 4);
  console.log("Missed occurrence passed: the owning machine reported the expired window without launching a task.");

} finally {
  await stop();
}
