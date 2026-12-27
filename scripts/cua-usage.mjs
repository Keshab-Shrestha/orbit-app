import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function sessionOf(item) {
  const name = item.toolName?.split(/__|[./:]/).at(-1);
  if (name === "computer_start") {
    const match = JSON.stringify(item.output ?? "").match(
      /Session started\. session_id: ([\w-]{1,64})\./,
    );
    return match?.[1];
  }
  if (name !== "computer_do" && name !== "computer_halt") return;
  let input = item.input;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return;
    }
  }
  return input?.session_id ?? input?.arguments?.session_id;
}

export function report(home) {
  const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const url = pathToFileURL(join(home, "userdata/statev2.sqlite"));
    url.search = "?mode=ro";
    db.prepare("ATTACH DATABASE ? AS projection").run(url.href);
    db.exec("PRAGMA query_only=ON; BEGIN");
    const rows = new Map(
      db
        .prepare(
          "SELECT session_id, SUM(driver_ms) driver_ms FROM computer_audit GROUP BY session_id",
        )
        .all()
        .map((r) => [r.session_id, { ...r, turns: 0, input: 0, output: 0, shared: 0, missing: 0 }]),
    );
    const links = new Map();
    for (const item of db
      .prepare(`SELECT thread_id,provider_turn_id,payload_json FROM projection.orchestration_v2_projection_turn_items
      WHERE type='dynamic_tool' AND json_extract(payload_json,'$.toolName') LIKE '%computer_%'`)
      .iterate()) {
      const id = sessionOf(JSON.parse(item.payload_json));
      if (!rows.has(id)) continue;
      if (!item.provider_turn_id) {
        rows.get(id).missing++;
        continue;
      }
      const key = JSON.stringify([item.thread_id, item.provider_turn_id]);
      if (!links.has(key)) links.set(key, new Set());
      links.get(key).add(id);
    }
    const usage = db.prepare(
      "SELECT input_tokens,output_tokens FROM usage_events WHERE thread_id=? AND turn_id=?",
    );
    for (const [key, ids] of links) {
      const event = usage.get(...JSON.parse(key));
      for (const id of ids) {
        const r = rows.get(id);
        if (ids.size > 1) {
          r.shared++;
          continue;
        }
        if (!event) {
          r.missing++;
          continue;
        }
        r.turns++;
        r.input += event.input_tokens;
        r.output += event.output_tokens;
      }
    }
    return Array.from(rows.values(), (r) => (r.turns ? r : { ...r, input: null, output: null }));
  } finally {
    db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.table(report(process.argv[2]));
