#!/usr/bin/env node
// A scripted Codex app-server for the isolated browser smoke. All tool calls
// go through Orbit's real MCP endpoint using this fixture thread's credential.
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const wire = JSON.parse(readFileSync(new URL("../../sidecar/src/provider/testFixtures/codexMultiAgentWire.json", import.meta.url), "utf8"));
const write = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const notice = (method, params) => write({ method, params });
const threads = new Map();
const interruptedFixtureTurns = new Map();
let requestId = 0;

if (process.argv.includes("--version")) {
  console.log("codex-cli 0.145.0");
  process.exit(0);
}
if (!process.argv.includes("app-server")) {
  console.log(process.argv.includes("mcp") ? "[]" : "Orbit fixture");
  process.exit(0);
}

function orbitServer(config) {
  return config?.["mcp_servers.orbit"] ?? config?.mcp_servers?.orbit;
}

async function callTool(server, name, args) {
  if (!server || new URL(server.url).hostname !== "127.0.0.1") {
    throw new Error("The scripted provider requires the fixture's loopback MCP server.");
  }
  const headers = { ...server.http_headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  async function post(method, params, notification = false) {
    const response = await fetch(server.url, {
      method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(name === "preview_open" ? 65_000 : 20_000),
      body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: ++requestId }), method, params }),
    });
    if (!response.ok) throw new Error(`MCP ${method} returned HTTP ${response.status}`);
    const session = response.headers.get("mcp-session-id");
    if (session) headers["mcp-session-id"] = session;
    const text = await response.text();
    if (notification) return;
    const data = response.headers.get("content-type")?.includes("text/event-stream")
      ? text.split("\n").find((line) => line.startsWith("data: "))?.slice(6)
      : text;
    const result = JSON.parse(data ?? "{}");
    if (result.error) throw new Error(result.error.message);
    return result.result;
  }
  const hello = await post("initialize", {
    protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "orbit-goal-fixture", version: "1" },
  });
  if (hello?.protocolVersion) headers["mcp-protocol-version"] = hello.protocolVersion;
  await post("notifications/initialized", {}, true);
  const result = await post("tools/call", { name, arguments: args });
  const text = result?.structuredContent?.text ?? (result?.content ?? []).map((item) => item.text ?? "").join("\n");
  if (result?.isError) throw new Error(`${name}: ${text}`);
  return text;
}

const longAnswer = "The scripted worker checked the release notes. ".repeat(8) + "Full conversation ending.";
const managerName = "Smoke Manager";
const workerName = "Smoke Writer";
const partTitle = "Draft smoke release notes";

const portions = [
  { agent: workerName, title: partTitle, instructions: "Draft the smoke release notes and check them." },
  { agent: workerName, title: "Review release checklist", instructions: "Review the release checklist and check it." },
];

async function playTurn(threadId, turn, params) {
  const state = threads.get(threadId);
  const input = JSON.stringify(params.input ?? []);
  const tool = (name, args) => callTool(state?.server, name, args);
  let final;
  if (input.includes("Resume your interrupted assignment") && input.includes("Recovery fixture release") && input.includes("Only finish the written response")) {
    appendFileSync(join(state.cwd, ".recovery-count"), "written-only\n");
    final = "Verified checkpoint retained. No actions repeated.";
  } else if (input.includes('Resume the interrupted task') && input.includes('Recovery fixture release')) {
    appendFileSync(join(state.cwd, ".recovery-count"), "resumed\n");
    writeFileSync(join(state.cwd, "release-notes.txt"), "Reviewed release notes\n");
    const item = { type: "commandExecution", id: randomUUID(), command: "npm test", cwd: state.cwd, processId: "42", source: "unifiedExecStartup", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    notice("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item });
    const check = spawnSync("npm", ["test"], { cwd: state.cwd, encoding: "utf8" });
    notice("item/completed", { threadId, turnId: turn.id, completedAtMs: Date.now(), item: { ...item, status: check.status === 0 ? "completed" : "failed", exitCode: check.status ?? 1, durationMs: 10, aggregatedOutput: check.stdout + check.stderr } });
    final = "Finished the recovery fixture from the saved checkout.";
  } else if (input.includes("Pause this recovery fixture after the first completed step")) {
    appendFileSync(join(state.cwd, ".recovery-count"), "started\n");
    const item = { type: "commandExecution", id: randomUUID(), command: "git status --short", cwd: state.cwd, processId: "42", source: "unifiedExecStartup", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    notice("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item });
    notice("item/completed", { threadId, turnId: turn.id, completedAtMs: Date.now(), item: { ...item, status: "completed", exitCode: 0, durationMs: 10, aggregatedOutput: "Checkout inspected" } });
    const checkpoint = { type: "agentMessage", id: randomUUID(), text: "Fixture checkpoint saved.", phase: "commentary", memoryCitation: null };
    notice("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item: { ...checkpoint, text: "" } });
    notice("item/agentMessage/delta", { threadId, turnId: turn.id, itemId: checkpoint.id, delta: checkpoint.text });
    notice("item/completed", { threadId, turnId: turn.id, completedAtMs: Date.now(), item: checkpoint });
    interruptedFixtureTurns.set(threadId, turn);
    return;
  } else if (process.env.ORBIT_FIXTURE_WORKFLOW_LOG && input.includes("Orbit unattended fixture step")) {
    const step = input.includes("Orbit unattended fixture step two") ? 2 : 1;
    appendFileSync(process.env.ORBIT_FIXTURE_WORKFLOW_LOG, JSON.stringify({ step, checkout: state.cwd, input }) + "\n");
    final = step === 1 ? "Verified first-step fixture evidence." : "Completed second-step fixture review.";
  } else if (input.includes("Reply to the owner in this room") && input.includes("Owner: Room direct ")) {
    const name = input.split("Owner: Room direct ").at(-1).match(/^[A-Za-z0-9 ]+/)?.[0];
    if (name === "hold") await delay(8000);
    final = `Room direct reply: ${name}.`;
  } else if (input.includes("Reply to the owner in this room") && input.includes("Owner: Room retry check")) {
    final = "Room retry reply.";
  } else if (input.includes("Room check ") && input.includes("Reply to the owner in this room")) {
    const theme = [...input.matchAll(/Room check (Daylight|Void)/g)].at(-1)?.[1];
    final = `Room reply received in ${theme}.`;
  } else if (input.includes("Review this checkout and save a recovery checkpoint.")) {
    final = await tool("agent", { action: "run", agent: "Checkout reviewer", title: "Recovery fixture release", instructions: "Pause this recovery fixture after the first completed step." });
  } else if (input.includes("Prepare the release notes for publication.") || input.includes("Review the release notes in this checkout.")) {
    const title = input.includes("Prepare the release notes for publication.") ? "Publish fixture release notes" : "Chat-started release check";
    final = await tool("agent", { action: "run", agent: "Checkout reviewer", title, instructions: portions[0].instructions });
  } else if (input.includes("glossary progress fixture")) {
    const saved = JSON.stringify(params).match(/\b\d+ of \d+ outputs verified/);
    final = "Saved glossary count: " + (saved?.[0] ?? "missing") + ".";
  } else if (input.includes("Prepare the layout fixture")) {
    final = "Ready for the layout test.";
  } else if (input.includes("open the smoke browser")) {
    await tool("preview_open", { url: process.env.ORBIT_FIXTURE_PREVIEW_URL });
    final = "Opened the smoke browser.";
  } else if (input.includes("Prepare and verify the smoke release with the project team")) {
    final = await tool("agent", { action: "run", agent: managerName, title: "Smoke release goal", instructions: "Plan the smoke release notes." });
  } else if (input.includes("Check smoke delivery")) {
    final = await tool("project_team", { action: "delivery" });
  } else if (input.includes("Plan the smoke release notes")) {
    final = await tool("agent", { action: "split", portions });
  } else if (input.includes(portions[1].instructions)) {
    final = "The release checklist has been reviewed.";
  } else if (input.includes(portions[0].instructions) || (input.includes("Requested changes for") && input.includes(partTitle))) {
    const revision = input.includes("Requested changes for");
    if (!revision && input.includes(portions[0].instructions)) await delay(6000);
    const hasCheckoutFixture = existsSync(join(state.cwd, ".orbit-review-fixture"));
    if (hasCheckoutFixture) {
      writeFileSync(join(state.cwd, "release-notes.txt"), revision ? "Revised release notes\n" : "Reviewed release notes\n");
      if (input.includes("Publish fixture release notes")) {
        writeFileSync(join(state.cwd, "review-summary.txt"), "Release notes reviewed.\n");
      }
    }
    const item = { type: "commandExecution", id: randomUUID(), command: revision ? "npm run test:revision" : hasCheckoutFixture ? "npm test" : "pnpm test", cwd: state.cwd,
      processId: "42", source: "unifiedExecStartup", status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    notice("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item });
    const check = hasCheckoutFixture ? spawnSync("npm", revision ? ["run", "test:revision"] : ["test"], { cwd: state.cwd, encoding: "utf8" }) : null;
    const exitCode = check ? check.status ?? 1 : 0;
    const completed = { ...item, status: exitCode === 0 ? "completed" : "failed",
      aggregatedOutput: check ? check.stdout + check.stderr : "Fixture checks passed", exitCode, durationMs: 20 };
    notice("item/completed", { threadId, turnId: turn.id, completedAtMs: Date.now(), item: completed });
    final = revision ? "I revised the release notes and reran the tests." : longAnswer;
    if (input.includes("Use the blue release rubric for this fixture.")) {
      final += "\n\nOrbit skill instructions reached this run.";
    }
  } else if (input.includes("Goal: Smoke release goal")) {
    final = "Review the pending team in Agents.";
  } else if (input.includes("finished more work after its first report")) {
    final = "The manager's later report reached the owner.";
  } else {
    final = "The fixture has received the result.";
  }
  const item = { type: "agentMessage", id: randomUUID(), text: final, phase: "final_answer", memoryCitation: null };
  notice("item/started", { threadId, turnId: turn.id, startedAtMs: Date.now(), item: { ...item, text: "" } });
  notice("item/agentMessage/delta", { threadId, turnId: turn.id, itemId: item.id, delta: final });
  notice("item/completed", { threadId, turnId: turn.id, completedAtMs: Date.now(), item });
  notice("turn/completed", { threadId, turn: { ...turn, items: [item], status: "completed" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line);
  const reply = (result) => write({ id, result });
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return reply({ userAgent: "orbit-goal-fixture/1", codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "macos" });
    case "account/read":
      return reply({ account: { type: "apiKey" }, requiresOpenaiAuth: false });
    case "config/read":
      return reply({ config: {}, origins: {} });
    case "model/list":
    case "skills/list":
      return reply({ data: [] });
    case "thread/start":
    case "thread/resume": {
      const threadId = params.threadId ?? randomUUID();
      const cwd = params.cwd ?? threads.get(threadId)?.cwd ?? process.cwd();
      const current = threads.get(threadId);
      threads.set(threadId, { cwd, server: orbitServer(params.config) ?? current?.server });
      return reply({ ...wire.responses.threadStart, cwd, thread: { ...wire.responses.threadStart.thread, id: threadId, sessionId: threadId, cwd, path: null } });
    }
    case "turn/start": {
      const { threadId } = params;
      const turn = { ...wire.responses.turnStart.turn, id: randomUUID() };
      reply({ turn });
      notice("turn/started", { threadId, turn });
      void playTurn(threadId, turn, params).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error("Scripted turn failed:", message);
        notice("turn/completed", { threadId, turn: { ...turn, status: "failed", error: { message, codexErrorInfo: null, additionalDetails: null } } });
      });
      return;
    }
    case "turn/interrupt": {
      const turn = interruptedFixtureTurns.get(params.threadId);
      if (turn) {
        interruptedFixtureTurns.delete(params.threadId);
        notice("turn/completed", { threadId: params.threadId, turn: { ...turn, status: "interrupted" } });
      }
      return reply({});
    }
    default:
      return reply({});
  }
});
