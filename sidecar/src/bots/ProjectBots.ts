import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  type Goal,
  GoalPortion,
  ProjectId,
  type ThreadId,
} from "@orbit/contracts";
import { PROJECT_BOT_RETRY } from "@orbit/shared/goalProgress";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { isOwnerChat, type ChatOrigin } from "../agents/OwnerChat.ts";
import { macResources } from "../background/MacResources.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import { saveProjectNote } from "../projectNotes/ProjectNotesEffect.ts";
import { projects } from "../workflows/BotStore.ts";

// ADR-185. Each project has exactly one bot. The owner talks with it in many chats. All its chats share the project notes and one job list.
// The bot plans and checks. Workers do the work. A job is a goal whose manager is the bot, so the scheduler and the plan card stay the same.

type Sql = SqlClient.SqlClient;

export interface ProjectBot {
  readonly project: string;
  readonly projectName: string;
  readonly name: string;
  readonly rules: string;
  /** The owner approves each plan before work starts. */
  readonly ask: boolean;
  /** Orbit tries a stopped part again when it did no work yet. */
  readonly retry: boolean;
}

const BOT_AGENT = "bot:";
/** The manager of a goal that a bot planned. */
export const botAgentId = (project: string): string => BOT_AGENT + project;
export const isBotGoal = (goal: Pick<Goal, "managerAgentId">): boolean => goal.managerAgentId.startsWith(BOT_AGENT);

const NAME_MAX = 60;
const RULES_MAX = 4000;
const JOBS_SHOWN = 8;
const PARTS_SHOWN = 6;

export const setup = Effect.fn("bots.setup")(function* (sql: Sql) {
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bots (
    project TEXT PRIMARY KEY, name TEXT NOT NULL, rules TEXT NOT NULL, ask INTEGER NOT NULL, retry INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_chats (thread TEXT PRIMARY KEY, project TEXT NOT NULL, noted TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_jobs (goal TEXT PRIMARY KEY, title TEXT NOT NULL)`;
});

type Saved = { readonly project: string; readonly name: string; readonly rules: string; readonly ask: number; readonly retry: number };
/** A project has its bot from the start. A row exists only after the owner changes something. */
const toBot = (project: { readonly id: string; readonly name: string }, row: Saved | undefined): ProjectBot => ({
  project: project.id,
  projectName: project.name,
  name: row?.name || `${project.name} bot`,
  rules: row?.rules ?? "",
  ask: row?.ask !== 0,
  retry: row?.retry !== 0,
});

export const botOf = Effect.fn("bots.of")(function* (sql: Sql, project: string) {
  yield* setup(sql);
  const [found] = yield* sql<{ id: string; name: string }>`
    SELECT project_id AS id, title AS name FROM projection_projects WHERE project_id = ${project} AND deleted_at IS NULL`;
  if (!found) return null;
  const [row] = yield* sql<Saved>`SELECT * FROM orbit_bots WHERE project = ${project}`;
  return toBot(found, row);
});

/** The bot of a chat, or null when the chat is not a chat of the owner with a bot. The shell and the stored project decide, not the model. */
export const botOfChat = Effect.fn("bots.ofChat")(function* (
  sql: Sql,
  chat: ChatOrigin & { readonly id: ThreadId; readonly projectId: string },
) {
  if (!isOwnerChat(chat)) return null;
  yield* setup(sql);
  const rows = yield* sql`SELECT 1 FROM orbit_bot_chats c WHERE c.thread = ${chat.id} AND c.project = ${chat.projectId}
    AND NOT EXISTS (SELECT 1 FROM task_runs t WHERE t.thread_id = c.thread)`;
  return rows.length ? yield* botOf(sql, chat.projectId) : null;
});

/** The goal that a bot chat still plans, or null. */
export const openPlan = (sql: Sql, thread: ThreadId) =>
  sql<{ id: string }>`SELECT goal_task_id AS id FROM goals WHERE manager_thread_id = ${thread} AND manager_agent_id LIKE ${BOT_AGENT + "%"}
    AND status IN ('planning', 'proposed') ORDER BY created_at DESC LIMIT 1`.pipe(Effect.map((rows) => rows[0]?.id ?? null));

export const nameJob = (sql: Sql, goal: string, title: string) =>
  setup(sql).pipe(Effect.andThen(sql`INSERT OR REPLACE INTO orbit_bot_jobs VALUES (${goal}, ${title})`), Effect.asVoid);

const Portions = Schema.fromJsonString(Schema.Array(GoalPortion));
interface Job {
  readonly id: string;
  readonly title: string;
  readonly thread: string;
  readonly chat: string;
  readonly status: string;
  readonly updated: string;
  readonly parts: ReadonlyArray<GoalPortion>;
}
const isOpen = (job: Job) =>
  job.status === "planning" || job.status === "proposed" ||
  (job.status === "approved" && job.parts.some((part) => part.dispatchState !== undefined && part.dispatchState !== "completed"));

/** The jobs of a project from all chats. Open jobs come first. */
const jobsOf = Effect.fn("bots.jobs")(function* (sql: Sql, project: string) {
  const rows = yield* sql<{ id: string; title: string | null; thread: string; chat: string; status: string; updated: string; portions: string }>`
    SELECT g.goal_task_id AS id, j.title, t.thread_id AS thread, json_extract(t.payload_json, '$.title') AS chat, g.status, g.updated_at AS updated, g.portions
    FROM goals g JOIN orchestration_v2_projection_threads t ON t.thread_id = g.manager_thread_id
    LEFT JOIN orbit_bot_jobs j ON j.goal = g.goal_task_id
    WHERE t.project_id = ${project} AND t.deleted_at IS NULL ORDER BY g.updated_at DESC LIMIT 40`;
  const jobs = rows.map(({ portions, title, ...row }): Job => {
    const parts = Option.getOrElse(Schema.decodeOption(Portions)(portions), () => []);
    return { ...row, title: title || row.chat || parts[0]?.title || "Job", parts };
  });
  return [...jobs.filter(isOpen), ...jobs.filter((job) => !isOpen(job))];
});

const PART_WORDS: Readonly<Record<NonNullable<GoalPortion["dispatchState"]>, string>> = {
  waiting: "waits for an earlier part", queued: "queued", running: "works now", completed: "done", needs_attention: "stopped, needs the owner",
};
const jobLine = (job: Job): string => {
  const head = `- "${job.title}" in chat "${job.chat}"`;
  if (job.status === "planning") return `${head}: no plan yet.`;
  if (job.status === "proposed") return `${head}: the plan waits for the approval of the owner.`;
  if (job.status === "stopped") return `${head}: stopped by the owner.`;
  const done = job.parts.filter((part) => part.dispatchState === "completed").length;
  const rest = job.parts.filter((part) => part.dispatchState !== "completed").slice(0, PARTS_SHOWN)
    .map((part) => `${part.title} (${part.agentName}, ${PART_WORDS[part.dispatchState ?? "queued"]})`);
  return `${head}: ${done} of ${job.parts.length} parts done${rest.length ? `. Open: ${rest.join("; ")}` : ""}.`;
};

const SAVE_RULE =
  "If this turn settles something, end your answer with one line for each item: `Decided: ...` or `Next: ...`. Orbit saves these lines in the project notes for all chats.";

const brief = (bot: ProjectBot): string =>
  [
    `You are ${bot.name}, the only bot of the project "${bot.projectName}". The owner leads the project and talks with you in many chats. ` +
      "All your chats share the project notes and one job list, so this chat can continue work from another chat.",
    "You plan and check. Workers do the work. Answer questions, status and small talk yourself. " +
      "For work, call the agent tool with action list, then action split with title (the name of the job) and portions. One portion is enough for a small job. Any worker may work for you. " +
      "Give each portion clear instructions and criteria, because a worker does not see this chat. Let another worker review important changes.",
    bot.ask
      ? "The owner approves each plan before work starts. After split, say the plan in short words and end your turn. "
      : "Orbit starts the plan at once. After split, end your turn. ",
    "The results come back to this chat by themselves. Check them against the request, then give the owner one answer. " +
      "Do not start a job that is already open in the job list. If no worker fits, tell the owner which worker is missing. Only the owner adds workers, on the Crew page.",
    bot.rules && `Rules of the owner for this bot:\n${bot.rules}`,
  ].filter(Boolean).join("\n");

/** What the bot gets with a message of the owner. `notes` is the block of project notes for a chat that starts. */
export const botNote = Effect.fn("bots.note")(function* (sql: Sql, bot: ProjectBot, first: boolean, notes: string) {
  const jobs = (yield* jobsOf(sql, bot.project)).slice(0, JOBS_SHOWN);
  const list = jobs.length
    ? `Jobs of this project now, from Orbit (use this for status, it is newer than any chat):\n${jobs.map(jobLine).join("\n")}`
    : "This project has no jobs yet.";
  const who = first ? brief(bot) : `You are ${bot.name}. Plan and check. Give work to workers with agent action split.`;
  return [who, list, SAVE_RULE].join("\n\n") + (first ? notes : "");
});

const NOTE_LINE = /^[\s*_>-]*(Decided|Next)[*_]*:[*_]*\s*(\S.*)$/gimu;
/** The lines of an answer that belong in the project notes. */
export const noteLines = (answer: string): string =>
  [...answer.matchAll(NOTE_LINE)].map(([, kind, text]) => `${kind!.toLowerCase() === "next" ? "Next" : "Decided"}: ${text!.trim()}`).join("\n");

/** Saves the decisions of finished bot turns. It reads each turn once. A repeat after a crash adds nothing twice. */
export const saveBotNotes = Effect.fn("bots.saveNotes")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const rows = yield* sql<{ thread: string; project: string; at: string; answer: string | null }>`
    SELECT c.thread, c.project, r.completed_at AS at,
      (SELECT json_extract(a.payload_json, '$.text') FROM orchestration_v2_projection_turn_items a
       WHERE a.run_id = r.run_id AND a.type = 'assistant_message' AND a.status = 'completed'
       AND coalesce(json_extract(a.payload_json, '$.phase'), 'final_answer') = 'final_answer' ORDER BY a.ordinal DESC LIMIT 1) AS answer
    FROM orbit_bot_chats c JOIN orchestration_v2_projection_runs r ON r.thread_id = c.thread
    WHERE r.status = 'completed' AND r.completed_at > c.noted ORDER BY r.completed_at LIMIT 20`;
  for (const row of rows) {
    const note = noteLines(row.answer ?? "");
    if (note) yield* saveProjectNote(ProjectId.make(row.project), note);
    yield* sql`UPDATE orbit_bot_chats SET noted = ${row.at} WHERE thread = ${row.thread}`;
  }
});

/** The note of a finished job: its name, then what each worker returned. */
export const finishedNote = Effect.fn("bots.finishedNote")(function* (goal: Goal, chat: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const [job] = yield* sql<{ title: string }>`SELECT title FROM orbit_bot_jobs WHERE goal = ${goal.goalTaskId}`;
  const first = (text: string | null | undefined) => (text ?? "").split("\n").map((line) => line.replace(/^[#>*\s-]+/u, "").trim()).find(Boolean)?.slice(0, 200) ?? "";
  return [`Finished: ${job?.title || chat}`, ...goal.portions.map((part) => `- ${part.agentName}, ${part.title}. ${first(part.result)}`.trim())].join("\n");
});

const Request = Schema.Struct({
  action: Schema.Literals(["list", "save", "chat"]),
  project: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  thread: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  name: Schema.optional(Schema.String.check(Schema.isMaxLength(NAME_MAX))),
  rules: Schema.optional(Schema.String.check(Schema.isMaxLength(RULES_MAX))),
  ask: Schema.optional(Schema.Boolean),
  retry: Schema.optional(Schema.Boolean),
});

export const botRequest = Effect.fn("bots.request")(function* (input: typeof Request.Type) {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const all = yield* projects(sql);
  if (input.action !== "list") {
    const project = all.find(({ id }) => id === input.project)?.id;
    const bot = project ? yield* botOf(sql, project) : null;
    if (!bot) return null;
    if (input.action === "chat") {
      if (!input.thread) return null;
      // A chat that has a message already stays what it is.
      const used = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${input.thread}`;
      if (used.length) return null;
      yield* sql`INSERT OR IGNORE INTO orbit_bot_chats VALUES (${input.thread}, ${bot.project}, ${DateTime.formatIso(yield* DateTime.now)})`;
    } else {
      const next = { name: input.name?.trim() ?? bot.name, rules: input.rules?.trim() ?? bot.rules, ask: input.ask ?? bot.ask, retry: input.retry ?? bot.retry };
      yield* sql`INSERT OR REPLACE INTO orbit_bots VALUES (${bot.project}, ${next.name}, ${next.rules}, ${next.ask ? 1 : 0}, ${next.retry ? 1 : 0})`;
    }
  }
  const saved = new Map((yield* sql<Saved>`SELECT * FROM orbit_bots`).map((row) => [row.project, row]));
  const chats = yield* sql<{ thread: string; project: string }>`SELECT thread, project FROM orbit_bot_chats`;
  // The newest run of a part wins.
  const workChats = new Map((yield* sql<{ task: string; thread: string }>`SELECT task_id AS task, thread_id AS thread FROM task_runs ORDER BY started_at`)
    .map((row) => [row.task, row.thread]));
  return {
    bots: yield* Effect.forEach(all, (project) =>
      jobsOf(sql, project.id).pipe(
        Effect.map((jobs) => ({
          ...toBot(project, saved.get(project.id)),
          chats: chats.filter((chat) => chat.project === project.id).map((chat) => chat.thread),
          jobs: jobs.map((job) => ({
            id: job.id, title: job.title, thread: job.thread, status: job.status, open: isOpen(job), updated: job.updated,
            parts: job.parts.map((part) => ({
              agent: part.agentId, name: part.agentName, title: part.title, state: part.dispatchState ?? null,
              thread: (part.startedTaskId && workChats.get(part.startedTaskId)) || null,
              retrying: part.dispatchError?.startsWith(PROJECT_BOT_RETRY) ?? false,
            })),
          })),
        })),
      )),
  };
});

export const projectBotRoute = HttpRouter.add("POST", "/api/rag/project-bots", Effect.gen(function* () {
  yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true, AuthOrchestrationOperateScope);
  if (!macResources) return HttpServerResponse.empty({ status: 404 });
  const reply = yield* botRequest(yield* HttpServerRequest.schemaBodyJson(Request));
  return HttpServerResponse.jsonUnsafe(reply ?? { error: "This project is not available. Refresh the list." },
    { status: reply ? 200 : 400, headers: { "Cache-Control": "no-store" } });
}));
