// @effect-diagnostics nodeBuiltinImport:off -- Read provenance from the local journal without changing authored notes.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

export function origins(store: DatabaseSync, ids?: readonly string[]) {
  const result = new Map<string, Set<string>>();
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE name='note_events'").get()) return result;
  const scope = ids ? " WHERE note_id IN (SELECT value FROM json_each(?))" : "";
  const rows = store.prepare(
    "SELECT note_id,CASE WHEN json_valid(origin) THEN json_extract(origin,'$.thread') END AS thread FROM note_events" +
      scope,
  );
  for (const entry of rows.iterate(...(ids ? [JSON.stringify(ids)] : []))) {
    const id = String(entry.note_id);
    const threads = result.get(id) ?? new Set<string>();
    threads.add(typeof entry.thread === "string" ? entry.thread : "");
    result.set(id, threads);
  }
  return result;
}

export function eligibleNote(body: string, threads: Set<string> | undefined, allowed: Set<string>) {
  if (/(?:^|\s)#memory\/temporary\b/i.test(body)) return false;
  if (!threads?.size) return !body.startsWith("Chat research · ");
  return [...threads].every((id) => !!id && allowed.has(id));
}

export function visibleNotes(
  home: string,
  allowed: Set<string>,
  ids: readonly string[],
  blocked: (text: string) => boolean,
) {
  const store = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const provenance = origins(store, ids);
    const kept = new Set<string>();
    const rows = store.prepare(
      "SELECT id,title,body FROM brain_notes WHERE id IN (SELECT value FROM json_each(?)) AND NOT EXISTS(SELECT 1 FROM note_privacy WHERE note_id=brain_notes.id)",
    );
    for (const row of rows.iterate(JSON.stringify(ids))) {
      const id = String(row.id);
      const body = String(row.body);
      if (
        eligibleNote(body, provenance.get(id), allowed) &&
        !blocked(String(row.title) + "\n" + body)
      )
        kept.add(id);
    }
    return kept;
  } finally {
    store.close();
  }
}

export function mergeableNotes(home: string, allowed: Set<string>) {
  const store = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    return [...origins(store)]
      .filter(([, threads]) => eligibleNote("", threads, allowed))
      .map(([id]) => id);
  } finally {
    store.close();
  }
}
