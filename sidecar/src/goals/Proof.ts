// @effect-diagnostics nodeBuiltinImport:off -- Reads only the date and the size of files that the part declared, and of pictures that Orbit saved.
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type { GoalPortion, OrchestrationV2TurnItem, TaskRun, ThreadId } from "@orbit/contracts";
import { requiredChecks, runEvidence, type RunEvidence } from "@orbit/shared/runEvidence";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { verificationFor } from "../workspace/verification.ts";
import { fileEvidence } from "./Execution.ts";

// ADR-186. A plan says how each part will be proved. Orbit looks for the proof itself. The words of the worker are never the proof.

type Proof = NonNullable<GoalPortion["proof"]>;
type Proved = NonNullable<GoalPortion["proved"]>;
type Picture = NonNullable<Proved["pictures"]>[number];

/** The newest pictures of a part, plus the first one. */
const PICTURES_KEPT = 6;
const FILES_KEPT = 12;

const setup = Effect.fn("proof.setup")(function* (sql: SqlClient.SqlClient) {
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_pictures (path TEXT PRIMARY KEY, thread TEXT NOT NULL, url TEXT NOT NULL, at INTEGER NOT NULL)`;
});

/** Orbit writes this when its own browser saves a picture, so a worker cannot claim a picture that Orbit did not take. */
export const recordPicture = Effect.fn("proof.recordPicture")(function* (picture: { path: string; thread: ThreadId; url: string; at: number }) {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  yield* sql`INSERT OR REPLACE INTO orbit_pictures VALUES (${picture.path}, ${picture.thread}, ${picture.url.slice(0, 400)}, ${picture.at})`;
});

/** What the worker reads about the proof of its part. */
export const proofBrief = (proof: Proof): string => {
  const rule = {
    pictures:
      "Open the page with preview_open and save pictures with preview_snapshot and save=true. The owner asked for these pictures. " +
      "If the page exists already, save one before you change anything. Save the last one after your last change. A picture that is older than your last change does not count.",
    check: "Run the check yourself after your last change. A check that failed, or that ran before your last change, does not count. Do not change the check to make it pass.",
    file: "Save the finished file in the project. Name the source of each fact in the file.",
    answer: "Give the finding in your answer. Say where you found it.",
  }[proof.kind];
  return `Proof for the owner: ${proof.how}\n${rule} Orbit looks for this proof itself. If you cannot give it, say why.`;
};

/**
 * True when a check is old only because something else changed the folder, for example another worker of the same job.
 * The check itself passed after the last change of this worker, so the part does not need to stop.
 */
export const changedByOthers = (evidence: RunEvidence, items: readonly OrchestrationV2TurnItem[]): boolean =>
  evidence.label === "Stale" &&
  runEvidence("done", items.map((item, position) => ({ position, item: { ...item, runId: null, verification: undefined } })))?.label === "Verified";

const modified = (path: string) => stat(path).then((file) => (file.isFile() && file.size > 0 ? file.mtimeMs : null), () => null);

async function newFiles(root: string | null, part: GoalPortion, items: readonly OrchestrationV2TurnItem[], since: number) {
  if (!root) return { files: [], newest: 0, complete: false };
  const wanted = part.outputs?.length ? part.outputs : (await fileEvidence(root, [], items)).files;
  const times = await Promise.all(wanted.map(async (name) => ({ name, at: await modified(resolve(root, name)) })));
  const files = times.filter((file) => file.at !== null && file.at >= since);
  return {
    files: files.slice(0, FILES_KEPT).map((file) => file.name),
    newest: Math.max(0, ...files.map((file) => file.at!)),
    complete: files.length > 0 && files.length === wanted.length,
  };
}

/** Looks for the proof that the plan promised. An answer has no proof that code can find, so it returns undefined. */
export const findProof = Effect.fn("proof.find")(function* (part: GoalPortion, run: TaskRun, items: readonly OrchestrationV2TurnItem[]) {
  const proof = part.proof;
  if (!proof || proof.kind === "answer") return undefined;
  const root = run.history?.checkout ?? null;
  const since = Date.parse(part.execution?.started ?? run.startedAt);
  if (proof.kind === "check") {
    const wanted = requiredChecks(proof.how.replace(/\s+(?:must\s+)?pass(?:es)?[.]?$/iu, ""));
    const evidence = yield* Effect.promise(() => verificationFor(root, items, wanted));
    const passed = evidence.records.filter((record) => record.result === "passed").map((record) => record.command.slice(0, 120));
    if (changedByOthers(evidence, items))
      return {
        state: "shown",
        note: "The check passed. Other files in this folder changed at the same time, so run it once more at the end.",
        checks: [...new Set(evidence.records.filter((record) => record.exitCode === 0 && !record.failed).map((record) => record.command.slice(0, 120)))],
      } satisfies Proved;
    return evidence.label === "Verified" && passed.length
      ? ({ state: "shown", note: "", checks: [...new Set(passed)] } satisfies Proved)
      : ({ state: "missing", note: evidence.records.length ? evidence.detail : "Orbit saw no check command in this part." } satisfies Proved);
  }
  const { files, newest, complete } = yield* Effect.promise(() => newFiles(root, part, items, since));
  if (proof.kind === "file") {
    return complete
      ? ({ state: "shown", note: "The file is new or changed.", files } satisfies Proved)
      : ({ state: "missing", note: files.length ? "Some files are missing or did not change." : "Orbit found no new file.", ...(files.length ? { files } : {}) } satisfies Proved);
  }
  const changes = items.flatMap((item) => {
    const end = item.type === "file_change" ? (item.completedAt ?? item.updatedAt) : null;
    return end ? [DateTime.toEpochMillis(end)] : [];
  });
  const first = changes.length ? Math.min(...changes) : newest || Infinity;
  const last = Math.max(newest, ...changes);
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const rows = yield* sql<{ path: string; url: string; at: number }>`
    SELECT path, url, at FROM orbit_pictures WHERE thread = ${run.threadId} AND at >= ${since} ORDER BY at`;
  const saved = yield* Effect.filter(rows, (row) => Effect.promise(() => modified(row.path)).pipe(Effect.map((at) => at !== null)));
  const pictures = saved.map((row): Picture => ({
    ...row,
    thread: run.threadId,
    when: last === 0 ? "now" : row.at >= last ? "after" : row.at < first ? "before" : "during",
  }));
  const kept = pictures.length > PICTURES_KEPT ? [pictures[0]!, ...pictures.slice(1 - PICTURES_KEPT)] : pictures;
  const fresh = pictures.some((picture) => picture.when === "after" || picture.when === "now");
  return {
    state: fresh ? "shown" : "missing",
    note: fresh ? "Orbit took these pictures while the worker did this part." : pictures.length ? "The last picture is older than the last change." : "The worker saved no pictures.",
    ...(kept.length ? { pictures: kept } : {}),
  } satisfies Proved;
});

/** The parts of a finished job without proof, in words for the bot. Empty when every promised proof is there. */
export const unprovedText = (parts: readonly GoalPortion[]): string => {
  const open = parts.flatMap((part, index) => (part.proved?.state === "missing" ? [`#${index + 1} ${part.title}: ${part.proved.note}`] : []));
  return open.length
    ? `Orbit looked for the promised proof and did not find it for these parts. Say this to the owner and do not call these parts done:\n${open.join("\n")}\n`
    : "";
};
