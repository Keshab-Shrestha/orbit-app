// @effect-diagnostics nodeBuiltinImport:off -- A derived local index beside the note store, which only the core writes.
import { DatabaseSync } from "node:sqlite";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { desktopRouting } from "../agents/SpecialistRouting.ts";
import { periodic } from "../background/InternalWorkers.ts";
import { deferWorker } from "../background/MacResources.ts";
import { requireOperateScope } from "../http.ts";
import { forkParked } from "../serverActivation.ts";
import { sensitive } from "./continuity.ts";
import { embed } from "./localEmbeddings.ts";

// The notes stay the only source. This file holds vectors only and can be deleted: the indexer makes it again.
const FILE = "memory-vectors.sqlite";
// Raise this when the model or the text of a part changes. An index with another number is emptied.
const VERSION = 1;
const SIZE = 768;
const BATCH = 6;
const TICK_BUDGET_MS = 50_000;

/** A note up to this length is one text for chat. A longer note also has one vector for each chunk. */
export const WHOLE_NOTE = 2400;
export const noteChunks = (body: string) => body.match(/[\s\S]{1,1600}/gu) ?? [];

// The same text as `passage` in web/src/orbit/knowledge/useLocalLinks.ts, so both make the same vector.
function overview(title: string, body: string) {
  const text = body
    .replace(/^(Chat research|Source) · .*\n/, "")
    .split("\nSearch references\n")[0]!
    .trim();
  const middle = Math.floor(text.length / 2);
  const excerpt =
    text.length <= 3200
      ? text
      : [text.slice(0, 1400), text.slice(middle - 450, middle + 450), text.slice(-900)].join("\n");
  return (title + "\n" + excerpt).slice(0, 4096);
}
/** Part 0 is the whole note. Part n is chunk n-1 of a long note. */
const partsOf = (title: string, body: string) => [
  overview(title, body),
  ...(body.length > WHOLE_NOTE
    ? noteChunks(body).map((chunk) => title.slice(0, 160) + "\n" + chunk)
    : []),
];

const openNotes = (home: string) => new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
const openIndex = (home: string) => new DatabaseSync(join(home, FILE), { readOnly: true });

/** The notes that can have vectors, with a stamp that changes on each edit. Private notes are not in it. */
function stamps(home: string) {
  const notes = openNotes(home);
  try {
    const has = (name: string) =>
      !!notes.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
    // Without the privacy table nothing says which notes are private, so nothing is indexed.
    if (!has("note_privacy") || !has("note_revisions")) return new Map<string, string>();
    const rows = notes.prepare(
      `SELECT id,updated_at||':'||coalesce((SELECT max(revision) FROM note_revisions WHERE note_id=n.id),0) stamp
       FROM brain_notes n WHERE NOT EXISTS(SELECT 1 FROM note_privacy WHERE note_id=n.id) ORDER BY updated_at DESC`,
    );
    return new Map([...rows.iterate()].map((row) => [String(row.id), String(row.stamp)]));
  } finally {
    notes.close();
  }
}

function indexed(index: DatabaseSync) {
  const rows = index.prepare("SELECT note_id,stamp FROM indexed_notes").iterate();
  return new Map([...rows].map((row) => [String(row.note_id), String(row.stamp)]));
}

/** `current` has up-to-date vectors. `pending` is new or edited since the last index run. */
export function coverage(home: string) {
  const live = stamps(home);
  const index = openIndex(home);
  try {
    const saved = indexed(index);
    const current = new Set<string>();
    const pending: string[] = [];
    for (const [id, stamp] of live)
      if (saved.get(id) === stamp) current.add(id);
      else pending.push(id);
    return { current, pending };
  } finally {
    index.close();
  }
}

function vectorOf(blob: unknown) {
  const bytes = blob as Uint8Array;
  return bytes.byteOffset % 4
    ? new Float32Array(bytes.slice().buffer)
    : new Float32Array(bytes.buffer, bytes.byteOffset, SIZE);
}

export type Match = { id: string; part: number; score: number };
/** The best part of each note in `current` that scores `least` or more, best first. */
export function nearest(
  home: string,
  query: readonly number[],
  current: ReadonlySet<string>,
  least: number,
  limit: number,
): Match[] {
  const index = openIndex(home);
  try {
    const q = Float32Array.from(query);
    const best = new Map<string, Match>();
    for (const row of index.prepare("SELECT note_id,part,vector FROM note_vectors").iterate()) {
      const vector = vectorOf(row.vector);
      let score = 0;
      for (let k = 0; k < SIZE; k++) score += vector[k]! * q[k]!;
      if (score < least) continue;
      const id = String(row.note_id);
      if (!current.has(id) || (best.get(id)?.score ?? -1) >= score) continue;
      best.set(id, { id, part: Number(row.part), score });
    }
    return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  } finally {
    index.close();
  }
}

function openForWrite(home: string) {
  const path = join(home, FILE);
  const index = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    // A vector can show what a note is about, so a deleted one must leave the file too.
    index.exec("PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=2000;");
    if (Number(index.prepare("PRAGMA user_version").get()?.user_version) !== VERSION)
      index.exec(`BEGIN;
        DROP TABLE IF EXISTS note_vectors;
        DROP TABLE IF EXISTS indexed_notes;
        CREATE TABLE indexed_notes(note_id TEXT PRIMARY KEY, stamp TEXT NOT NULL) STRICT;
        CREATE TABLE note_vectors(id INTEGER PRIMARY KEY, note_id TEXT NOT NULL, part INTEGER NOT NULL, vector BLOB NOT NULL) STRICT;
        CREATE INDEX note_vectors_note ON note_vectors(note_id);
        PRAGMA user_version=${VERSION};
        COMMIT;`);
    return index;
  } catch (cause) {
    index.close();
    throw cause;
  }
}

function transaction(index: DatabaseSync, work: () => void) {
  index.exec("BEGIN IMMEDIATE");
  try {
    work();
    index.exec("COMMIT");
  } catch (cause) {
    index.exec("ROLLBACK");
    throw cause;
  }
}

/** Removes vectors of notes that are deleted, private or edited. */
export function prune(home: string) {
  const live = stamps(home);
  const index = openForWrite(home);
  try {
    const old = [...indexed(index)].filter(([id, stamp]) => live.get(id) !== stamp);
    if (!old.length) return 0;
    const vectors = index.prepare("DELETE FROM note_vectors WHERE note_id=?");
    const note = index.prepare("DELETE FROM indexed_notes WHERE note_id=?");
    transaction(index, () => {
      for (const [id] of old) {
        vectors.run(id);
        note.run(id);
      }
    });
    return old.length;
  } finally {
    index.close();
  }
}

function save(home: string, id: string, stamp: string, vectors: readonly (readonly number[])[]) {
  const index = openForWrite(home);
  try {
    transaction(index, () => {
      index.prepare("DELETE FROM note_vectors WHERE note_id=?").run(id);
      const add = index.prepare("INSERT INTO note_vectors(note_id,part,vector) VALUES(?,?,?)");
      for (const [part, vector] of vectors.entries())
        add.run(id, part, new Uint8Array(Float32Array.from(vector).buffer));
      index.prepare("INSERT OR REPLACE INTO indexed_notes(note_id,stamp) VALUES(?,?)").run(id, stamp);
    });
  } finally {
    index.close();
  }
}

function readNote(home: string, id: string) {
  const notes = openNotes(home);
  try {
    const row = notes.prepare("SELECT title,body FROM brain_notes WHERE id=?").get(id);
    return row ? { title: String(row.title), body: String(row.body) } : undefined;
  } finally {
    notes.close();
  }
}

const attempt = <A>(work: () => A) =>
  Effect.try({ try: work, catch: (cause) => ({ _tag: "MemoryIndexUnavailable", cause }) as const });

/** Adds vectors for new and edited notes until the time is used or the computer is busy. */
export const fill = Effect.fn("memoryVectors.fill")(function* (
  home: string,
  budget = TICK_BUDGET_MS,
  busy: () => boolean = () => deferWorker("memory-index"),
) {
  const began = yield* Clock.currentTimeMillis;
  const live = yield* attempt(() => stamps(home));
  const { pending } = yield* attempt(() => coverage(home));
  let added = 0;
  for (const id of pending) {
    const note = yield* attempt(() => readNote(home, id));
    if (!note) continue;
    // A note with a secret gets an entry without vectors, so that no later run reads it again.
    const texts = sensitive(note.title + "\n" + note.body) ? [] : partsOf(note.title, note.body);
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const batch = yield* embed(texts.slice(i, i + BATCH)).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.timeout("45 seconds"),
      );
      for (const vector of batch) if (vector) vectors.push(vector);
    }
    if (vectors.length !== texts.length) continue;
    // An edit or a privacy change during the work makes this result old. The next run does it again.
    if ((yield* attempt(() => stamps(home))).get(id) !== live.get(id)) continue;
    yield* attempt(() => save(home, id, live.get(id)!, vectors));
    added++;
    if (texts.length && ((yield* Clock.currentTimeMillis) - began >= budget || busy())) break;
  }
  return added;
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!desktopRouting) return;
    const home = yield* Config.String("ORBIT_HOME").pipe(Effect.orElseSucceed(() => ""));
    if (!home) return;
    const scheduled = yield* periodic("memory-index", "Memory search index", fill(home));
    // Removal never waits for a quiet computer. Only the embedding work does.
    yield* forkParked(
      Effect.sleep("20 seconds").pipe(
        Effect.andThen(
          attempt(() => prune(home)).pipe(
            Effect.andThen(scheduled),
            Effect.catch((cause) => Effect.logDebug("Memory index run stopped", { cause })),
            Effect.repeat(Schedule.spaced(Duration.minutes(1))),
          ),
        ),
      ),
    );
  }),
);

/** The whole-note vectors for the Memory orb: header length, JSON header, then the floats in the same order. */
function overviewVectors(home: string) {
  const { current } = coverage(home);
  const index = openIndex(home);
  try {
    const rows = index
      .prepare(
        "SELECT v.note_id,v.vector,n.stamp FROM note_vectors v JOIN indexed_notes n ON n.note_id=v.note_id WHERE v.part=0",
      )
      .all()
      .filter((row) => current.has(String(row.note_id)));
    const json = JSON.stringify(
      rows.map((row) => [row.note_id, Number(String(row.stamp).split(":")[0])]),
    );
    const head = Buffer.from(json + " ".repeat((4 - (Buffer.byteLength(json) % 4)) % 4));
    const bytes = new Uint8Array(4 + head.length + rows.length * SIZE * 4);
    new DataView(bytes.buffer).setUint32(0, head.length, true);
    bytes.set(head, 4);
    for (const [i, row] of rows.entries())
      bytes.set(row.vector as Uint8Array, 4 + head.length + i * SIZE * 4);
    return bytes;
  } finally {
    index.close();
  }
}

export const memoryVectorsRoute = HttpRouter.add(
  "POST",
  "/api/rag/note-vectors",
  requireOperateScope(
    Effect.gen(function* () {
      if (!desktopRouting) return HttpServerResponse.empty({ status: 404 });
      const home = yield* Config.String("ORBIT_HOME");
      const bytes = yield* attempt(() => overviewVectors(home));
      return HttpServerResponse.uint8Array(bytes, {
        headers: { "cache-control": "no-store", "content-type": "application/octet-stream" },
      });
    }).pipe(Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 }))),
  ),
);
