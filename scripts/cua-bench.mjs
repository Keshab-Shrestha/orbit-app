import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { createComputerReplies } from "../sidecar/src/computer/ComputerReply.ts";
import { report } from "./cua-usage.mjs";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "orbit-cua-fixture-"));
try {
  mkdirSync(join(temp, "userdata"));
  const db = new DatabaseSync(join(temp, "orbit.sqlite"));
  const items = new DatabaseSync(join(temp, "userdata/statev2.sqlite"));
  db.exec(`CREATE TABLE computer_audit(session_id,driver_ms);
    CREATE TABLE usage_events(thread_id,turn_id,input_tokens,output_tokens);
    INSERT INTO computer_audit VALUES ('a',2),('a',3),('b',1);
    INSERT INTO usage_events VALUES ('t','x',90,9),('other','x',900,99),('t','z',42,3);`);
  items.exec(
    "CREATE TABLE orchestration_v2_projection_turn_items(thread_id,provider_turn_id,type,payload_json)",
  );
  const add = items.prepare(
    "INSERT INTO orchestration_v2_projection_turn_items VALUES ('t',?,'dynamic_tool',?)",
  );
  add.run(
    "x",
    JSON.stringify({
      toolName: "computer_start",
      output: { text: "Session started. session_id: a." },
    }),
  );
  for (const [turn, id] of [
    ["x", "a"],
    ["z", "a"],
    ["z", "b"],
    ["y", "b"],
  ])
    add.run(
      turn,
      JSON.stringify({ toolName: "mcp__orbit__computer_do", input: { session_id: id } }),
    );
  items.close();
  db.close();
  const usage = report(temp);
  assert.deepEqual(
    usage.find((r) => r.session_id === "a"),
    { session_id: "a", driver_ms: 5, turns: 1, input: 90, output: 9, shared: 1, missing: 0 },
  );
  assert.equal(usage.find((r) => r.session_id === "b").input, null);
  const raw = execFileSync(
    "cargo",
    [
      "run",
      "--quiet",
      "--locked",
      "--manifest-path",
      "core/Cargo.toml",
      "-p",
      "orbit-computer",
      "--example",
      "cua_bench",
    ],
    { cwd, encoding: "utf8", maxBuffer: 8000000 },
  );
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => {
      const { replies, ...row } = JSON.parse(line);
      const start = performance.now();
      const format = createComputerReplies();
      const words = replies.map((reply, i) => {
        const result =
          i === 0
            ? format.start({ kind: "reply", reply }, "fixture")
            : format.action({ kind: "reply", reply }, "click","fixture");
        row.ok &&= result.ok && (!i || result.text.includes(reply.texts[0].value));
        return result.text;
      });
      row.wall_us += Math.round(1000 * (performance.now() - start));
      return {
        ...row,
        tool_calls: words.length,
        model_turns: 0,
        input_tokens: 0,
        output_tokens: 0,
        bytes: Buffer.byteLength(words.join("")),
      };
    });
  assert.equal(rows.length, 30);
  const result = JSON.stringify(rows, null, 2) + "\n";
  const dest = process.argv[2] ?? join(temp, "report.json");
  writeFileSync(dest, result, { flag: "wx" });
  console.table(JSON.parse(readFileSync(dest, "utf8")));
  assert(
    rows.every((r) => r.ok),
    "A fixture failed",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
