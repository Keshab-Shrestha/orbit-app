// @effect-diagnostics nodeBuiltinImport:off -- Read-only SQLite and content digests for local task revisions.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { TaskRunSkillContext } from "@orbit/contracts";
import * as Schema from "effect/Schema";

const parse = Schema.decodeUnknownOption(Schema.fromJsonString(TaskRunSkillContext));
export function runContext(json: string | null) {
  const parsed = parse(json);
  return parsed._tag === "Some" ? parsed.value : null;
}
export function revisions(json: string | null) {
  const context = runContext(json);
  return {
    soul: context?.soulVersion ?? null,
    skills: (context?.included ?? [])
      .filter((s) => s.id.startsWith("own:"))
      .map((s) => ({ id: s.id, revision: s.revision ?? null })),
  };
}
export function skillRevision(text: string) {
  return createHash("sha256").update(text.trim()).digest("hex");
}
export function soulRecord(agent: string | null, prompt: string) {
  const home = process.env.ORBIT_HOME;
  if (!home || !agent) return {};
  try {
    const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
    try {
      const row = db
        .prepare("SELECT version,body FROM agent_souls WHERE agent_id=? ORDER BY version DESC LIMIT 1")
        .get(agent);
      if (
        typeof row?.body === "string" &&
        row.body.trim() &&
        prompt.includes(row.body.trim()) &&
        typeof row.version === "number"
      )
        return { soulVersion: row.version };
    } finally {
      db.close();
    }
  } catch {
    return {};
  }
  return {};
}
