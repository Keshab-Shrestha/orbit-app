import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { looksSecret } from "../projectNotes/ProjectNotes.ts";

// The guide of a project: what the owner decided once, so no bot or worker asks again. The project notes are a log and old entries leave the
// context. The guide always stays in it. A bot only proposes a line. The owner keeps it, and only kept lines reach a prompt.

type Sql = SqlClient.SqlClient;

export const GUIDE_KINDS = ["principle", "goal", "research"] as const;
export type GuideKind = (typeof GUIDE_KINDS)[number];
const TITLES: Readonly<Record<GuideKind, string>> = {
  principle: "Principles (defaults, and what must never happen)",
  goal: "Goals (priorities, and how the owner measures them)",
  research: "Research (how to test an idea before it is built)",
};

export const GUIDE_LINE_MAX = 200;
/** The guide goes into many prompts, so each list stays short. */
const KEPT_MAX = 12;
const WAITING_MAX = 20;
const PER_TURN = 3;

export interface GuideLine {
  readonly id: number;
  readonly kind: GuideKind;
  readonly text: string;
  /** The bot proposed it and the owner has not decided. */
  readonly waiting: boolean;
  /** The chat of the proposal, or null when the owner wrote the line. */
  readonly thread: string | null;
}

// A dropped line stays as a row, so a bot cannot propose the same line again.
const setup = (sql: Sql) => sql`CREATE TABLE IF NOT EXISTS orbit_project_guide (
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL COLLATE NOCASE,
  state TEXT NOT NULL CHECK (state IN ('kept', 'waiting', 'dropped')), thread TEXT, at INTEGER NOT NULL, UNIQUE (project, kind, text))`;

export const guideOf = Effect.fn("guide.of")(function* (sql: Sql, project: string) {
  yield* setup(sql);
  const rows = yield* sql<{ id: number; kind: GuideKind; text: string; state: string; thread: string | null }>`
    SELECT id, kind, text, state, thread FROM orbit_project_guide WHERE project = ${project} AND state <> 'dropped' ORDER BY id`;
  return rows.map(({ state, ...row }): GuideLine => ({ ...row, waiting: state === "waiting" }));
});

/** The guide for a prompt, or an empty text. Lines that wait for the owner are not in it. */
export const guideBlock = Effect.fn("guide.block")(function* (sql: Sql, project: string) {
  const kept = (yield* guideOf(sql, project)).filter((line) => !line.waiting);
  if (kept.length === 0) return "";
  const lists = GUIDE_KINDS.flatMap((kind) => {
    const lines = kept.filter((line) => line.kind === kind);
    return lines.length ? [`${TITLES[kind]}:\n${lines.map((line) => `- ${line.text}`).join("\n")}`] : [];
  });
  return `Guide of this project. The owner decided these lines. Follow them, and do not ask about them again:\n${lists.join("\n")}`;
});

/** What a bot must do with the guide. */
export const GUIDE_RULE =
  "Before you ask the owner something, check the guide of the project. When the guide answers it, use that answer and say so. " +
  "When an answer of the owner also holds for later work in this project, end your answer with one line for it: `Keep as principle: ...`, `Keep as goal: ...` or `Keep as research: ...`. " +
  `Use plain words and at most ${GUIDE_LINE_MAX} characters. The owner decides if the line joins the guide. Never put a secret in it.`;

const KEEP_LINE = /^[\s*_>-]*Keep as (principle|goal|research)[*_]*:[*_]*\s*(\S.*)$/gimu;
export const proposedLines = (answer: string): ReadonlyArray<{ readonly kind: GuideKind; readonly text: string }> =>
  [...answer.matchAll(KEEP_LINE)]
    .map(([, kind, text]) => ({ kind: kind!.toLowerCase() as GuideKind, text: text!.replace(/[*_\s]+$/u, "") }))
    .filter(({ text }) => /\p{L}/u.test(text) && text.length <= GUIDE_LINE_MAX && !looksSecret(text))
    .slice(0, PER_TURN);

/** Keeps what a bot proposed for the owner to decide. A known or dropped line is not proposed again. */
export const proposeGuide = Effect.fn("guide.propose")(function* (sql: Sql, project: string, thread: string, answer: string) {
  const lines = proposedLines(answer);
  if (lines.length === 0) return;
  const now = yield* Clock.currentTimeMillis;
  let room = WAITING_MAX - (yield* guideOf(sql, project)).filter((line) => line.waiting).length;
  for (const { kind, text } of lines) {
    if (room-- <= 0) return;
    yield* sql`INSERT OR IGNORE INTO orbit_project_guide (project, kind, text, state, thread, at) VALUES (${project}, ${kind}, ${text}, 'waiting', ${thread}, ${now})`;
  }
});

export interface GuideChange {
  readonly op?: "add" | "keep" | "drop" | undefined;
  readonly kind?: GuideKind | undefined;
  readonly text?: string | undefined;
  readonly line?: number | undefined;
}

/** A change of the owner. Gives the reason when it is refused, or an empty text. */
export const changeGuide = Effect.fn("guide.change")(function* (sql: Sql, project: string, change: GuideChange) {
  const lines = yield* guideOf(sql, project);
  const isFull = (kind: GuideKind) => lines.filter((line) => line.kind === kind && !line.waiting).length >= KEPT_MAX;
  const full = `This list is full. Remove a line first. A list holds ${KEPT_MAX} lines.`;
  if (change.op === "add") {
    const text = change.text?.replace(/\s+/gu, " ").trim() ?? "";
    if (!change.kind || !text) return "Write the line first.";
    if (looksSecret(text)) return "This line looks like it holds a secret, so Orbit did not save it.";
    if (lines.some((line) => line.kind === change.kind && !line.waiting && line.text.toLowerCase() === text.toLowerCase())) return "";
    if (isFull(change.kind)) return full;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT INTO orbit_project_guide (project, kind, text, state, thread, at) VALUES (${project}, ${change.kind}, ${text}, 'kept', NULL, ${now})
      ON CONFLICT (project, kind, text) DO UPDATE SET state = 'kept', text = excluded.text`;
    return "";
  }
  const line = lines.find(({ id }) => id === change.line);
  if (!line || !change.op) return "This line is not in the guide any more.";
  if (change.op === "keep" && line.waiting && isFull(line.kind)) return full;
  yield* sql`UPDATE orbit_project_guide SET state = ${change.op === "keep" ? "kept" : "dropped"} WHERE id = ${line.id} AND project = ${project}`;
  return "";
});
