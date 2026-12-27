// Exercise the bundled helper without starting the app or reading user data.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const child = spawn(process.argv[2], [], { stdio: ["pipe", "pipe", "inherit"] });
const exited = once(child, "exit");
const timeout = setTimeout(() => child.kill("SIGKILL"), 8000);
const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
function write(type, fields = {}) {
  child.stdin.write(JSON.stringify({version:3, type, ...fields}) + "\n");
}
async function read(type) {
  const {value} = await lines.next();
  assert.ok(value, "Monitor closed before " + type);
  const event = JSON.parse(value);
  assert.equal(event.version, 3);
  assert.equal(event.type, type, event.message);
  return event;
}
try {
  const hello = await read("hello");
  assert.equal(hello.sidecarPid, child.pid);
  assert.equal(hello.arch, "arm64");
  write("configure", {rootPid:process.pid, sampleIntervalMs:0, externalProcesses:[{pid:process.ppid}]});
  write("sampleNow", {requestId:"first"});
  const first = await read("snapshot");
  assert.equal(first.requestId, "first");
  assert.ok(first.processes.some(p => p.pid === child.pid && p.ppid === process.pid));
  assert.ok(first.processes.some(p => p.pid === process.pid && p.residentBytes > 0));
  assert.ok(first.externalProcesses.some(p => p.pid === process.ppid && p.startTimeMs > 0));
  write("setExternalProcesses",{processes:[]});
  await delay(120);
  write("sampleNow", {requestId:"second"});
  const second = await read("snapshot");
  assert.ok(second.sampledAtUnixMs > first.sampledAtUnixMs && second.sequence > first.sequence);
  assert.equal(second.externalProcesses.length, 0);
  write("readHistory",{requestId:"history",windowMs:5000});
  const history = await read("historyChunk");
  assert.ok(history.done && history.snapshots.length === 2);
  write("processTable",{requestId:"table"});
  const table = await read("processTable");
  assert.ok(table.processes.some(p => p.pid === child.pid));
  write("setStreaming",{enabled:true});
  write("setSampleInterval",{sampleIntervalMs:150});
  await read("snapshot");
  write("shutdown");
  assert.equal((await exited)[0], 0);
  console.log("Mac process monitor v3 passed · parent, samples, history, process table, stream, shutdown");
} finally {
  clearTimeout(timeout);
  child.kill();
}
