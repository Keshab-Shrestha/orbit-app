import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationOperateScope,
  type Goal,
  GoalPortion,
  ProjectId,
  type ThreadId,
} from "@orbit/contracts";
import { PROJECT_BOT_RETRY } from "@orbit/shared/goalProgress";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { managerRegistryLock } from "../agents/ManagerIdentity.ts";
import { helperLessons, jobLesson, jobRecord, type JobRating, type JobRecord, lessonLines, skillLines, SMALL_JOB } from "../agents/ManagerGrowth.ts";
import { jobRatings, proposeLearned, rateJob, recordJob } from "../agents/ManagerLookup.ts";
import { learnedLines } from "../agents/ManagerNote.ts";
import { isOwnerChat, type ChatOrigin } from "../agents/OwnerChat.ts";
import * as ServerConfig from "../config.ts";
import { desktopHost } from "../desktopHost.ts";
import { authenticateRawRouteWithScope } from "../http.ts";
import { scratchCheck } from "../project/scratchRoot.ts";
import { saveProjectNote } from "../projectNotes/ProjectNotesEffect.ts";
import { projects } from "../workflows/BotStore.ts";
import { heldPlans } from "./PlanRisk.ts";
import { changeGuide, GUIDE_KINDS, GUIDE_LINE_MAX, GUIDE_RULE, guideBlock, guideOf, proposeGuide } from "./ProjectGuide.ts";

// ADR-185. Each project has exactly one bot. The owner talks with it in many chats. All its chats share the project notes and one job list.
// The bot plans, checks and does small jobs itself. Workers do the larger work. A job is a goal whose manager is the bot, so the scheduler and the plan card stay the same.

type Sql = SqlClient.SqlClient;

export interface ProjectBot {
  readonly project: string;
  readonly projectName: string;
  readonly name: string;
  readonly rules: string;
  /** The owner approves every plan. When this is off, only a plan with a risk waits (PlanRisk.ts). */
  readonly ask: boolean;
  /** Orbit tries a stopped part again when it did no work yet. */
  readonly retry: boolean;
  /** Orbit woke this chat, so the owner did not ask for its work. */
  readonly woken?: boolean;
}

const BOT_AGENT = "bot:";
/** The manager of a goal that a bot planned. */
export const botAgentId = (project: string): string => BOT_AGENT + project;
export const isBotGoal = (goal: Pick<Goal, "managerAgentId">): boolean => goal.managerAgentId.startsWith(BOT_AGENT);

/** What may wake a bot. Everything is off until the owner turns it on. */
export interface WakeRules {
  /** A failed check or a new comment on a pull request of the owner. */
  readonly pulls: boolean;
  /** A new issue on GitHub. */
  readonly issues: boolean;
  /** The time of the morning check, for example 08:00. Empty means off. */
  readonly morning: string;
  readonly looked: number | null;
  /** Why the last look failed, or an empty text. */
  readonly problem: string;
}
export const WAKES_PER_DAY = 3;
/** The start of the id of a message that Orbit wrote to wake a bot. */
export const WAKE_MESSAGE = "bot-wake:";
const NO_WAKES: WakeRules = { pulls: false, issues: false, morning: "", looked: null, problem: "" };

const NAME_MAX = 60;
const RULES_MAX = 4000;
const JOBS_SHOWN = 8;
const PARTS_SHOWN = 6;

export const setup = Effect.fn("bots.setup")(function* (sql: Sql) {
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bots (
    project TEXT PRIMARY KEY, name TEXT NOT NULL, rules TEXT NOT NULL, ask INTEGER NOT NULL, retry INTEGER NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_chats (thread TEXT PRIMARY KEY, project TEXT NOT NULL, noted TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_jobs (goal TEXT PRIMARY KEY, title TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_plan_lessons (goal TEXT PRIMARY KEY, codes TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_small_jobs (id TEXT PRIMARY KEY, project TEXT NOT NULL, thread TEXT NOT NULL, title TEXT NOT NULL, at TEXT NOT NULL)`;
  // ADR-186. The rules of the owner, what Orbit has seen, and each time that Orbit woke a bot.
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_wake_rules (project TEXT PRIMARY KEY, pulls INTEGER NOT NULL, issues INTEGER NOT NULL,
    morning TEXT NOT NULL, looked INTEGER, problem TEXT NOT NULL)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_seen (project TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (project, key))`;
  yield* sql`CREATE TABLE IF NOT EXISTS orbit_bot_wakes (thread TEXT PRIMARY KEY, project TEXT NOT NULL, at INTEGER NOT NULL, day TEXT NOT NULL,
    title TEXT NOT NULL, mode TEXT NOT NULL, raised INTEGER NOT NULL)`;
});

type Saved = { readonly project: string; readonly name: string; readonly rules: string; readonly ask: number; readonly retry: number };
const defaultName = (projectName: string): string => `${projectName} bot`;
/** `ask` was 1 by default before plans had a risk check, so only 2 means that the owner chose to see every plan. */
const ASK_ALWAYS = 2;
/** A project has its bot from the start. A row exists only after the owner changes something. */
const toBot = (project: { readonly id: string; readonly name: string }, row: Saved | undefined): ProjectBot => ({
  project: project.id,
  projectName: project.name,
  name: row?.name || defaultName(project.name),
  rules: row?.rules ?? "",
  ask: row?.ask === ASK_ALWAYS,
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
  yield* setup(sql);
  // Only Orbit's code writes this table, so a chat cannot claim that Orbit woke it.
  const woken = (yield* sql`SELECT 1 FROM orbit_bot_wakes WHERE thread = ${chat.id}`).length > 0;
  if (!woken && !isOwnerChat(chat)) return null;
  const rows = yield* sql`SELECT 1 FROM orbit_bot_chats c WHERE c.thread = ${chat.id} AND c.project = ${chat.projectId}
    AND NOT EXISTS (SELECT 1 FROM task_runs t WHERE t.thread_id = c.thread)`;
  const bot = rows.length ? yield* botOf(sql, chat.projectId) : null;
  // The owner did not ask for this work, so the plan always waits.
  return bot && woken ? { ...bot, ask: true, woken: true } : bot;
});

/** Gives a new chat of a project its bot, also when the chat starts from a phone or another view. Older chats stay what they are. */
export const joinProjectBot = Effect.fn("bots.join")(function* (sql: Sql, chat: ChatOrigin & { readonly id: ThreadId; readonly projectId: string }) {
  if (!desktopHost || !isOwnerChat(chat)) return;
  yield* setup(sql);
  const at = DateTime.formatIso(yield* DateTime.now);
  yield* sql`INSERT OR IGNORE INTO orbit_bot_chats SELECT ${chat.id}, ${chat.projectId}, ${at}
    WHERE NOT EXISTS (SELECT 1 FROM task_runs WHERE thread_id = ${chat.id})`;
});

/** The goal that a bot chat still plans, or null. */
export const openPlan = (sql: Sql, thread: ThreadId) =>
  sql<{ id: string }>`SELECT goal_task_id AS id FROM goals WHERE manager_thread_id = ${thread} AND manager_agent_id LIKE ${BOT_AGENT + "%"}
    AND status IN ('planning', 'proposed') ORDER BY created_at DESC LIMIT 1`.pipe(Effect.map((rows) => rows[0]?.id ?? null));

export const nameJob = (sql: Sql, goal: string, title: string) =>
  setup(sql).pipe(Effect.andThen(sql`INSERT OR REPLACE INTO orbit_bot_jobs VALUES (${goal}, ${title})`), Effect.asVoid);

/** Saves which lessons a plan uses. A plan that is written again replaces its list. */
export const saveUsedLessons = (sql: Sql, goal: string, lessons: ReadonlyArray<string>) => {
  const codes = [...new Set(lessons.flatMap((text) => text.toLowerCase().match(/\b[0-9a-f]{6}\b/gu) ?? []))];
  return setup(sql).pipe(Effect.andThen(sql`INSERT OR REPLACE INTO orbit_plan_lessons VALUES (${goal}, ${codes.join(" ")})`), Effect.asVoid);
};
const usedLessons = (sql: Sql, goal: string) =>
  sql<{ codes: string }>`SELECT codes FROM orbit_plan_lessons WHERE goal = ${goal}`.pipe(Effect.map(([row]) => (row?.codes ?? "").split(" ").filter(Boolean)));

/** The job whose results or problem started a turn of the bot. GoalScheduler puts the id of a part into that message id. */
const answeredJob = Effect.fn("bots.answeredJob")(function* (sql: Sql, thread: string, message: string | null) {
  const part = /^goal-(?:final|help):([0-9a-f-]{36})/u.exec(message ?? "")?.[1];
  if (!part) return null;
  const [goal] = yield* sql<{ id: string }>`SELECT goal_task_id AS id FROM goals WHERE manager_thread_id = ${thread} AND instr(portions, ${part}) > 0 LIMIT 1`;
  return goal?.id ?? null;
});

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
export const jobsOf = Effect.fn("bots.jobs")(function* (sql: Sql, project: string) {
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

const SMALL_SHOWN = 8;
interface SmallJob { readonly id: string; readonly title: string; readonly thread: string; readonly at: string }
const smallJobsOf = (sql: Sql, project: string) =>
  sql<SmallJob>`SELECT s.id, s.title, s.thread, s.at FROM orbit_small_jobs s JOIN orchestration_v2_projection_threads t ON t.thread_id = s.thread
    WHERE s.project = ${project} AND t.deleted_at IS NULL ORDER BY s.at DESC LIMIT ${SMALL_SHOWN}`;
const smallRecord = (job: SmallJob, project: string): JobRecord => ({ goal: job.id, project, title: job.title, at: job.at, done: true, trouble: [] });

/** The first heading or line of a brief. */
const briefTitle = (markdown: string): string =>
  markdown.split("\n").map((line) => line.replace(/^[#>*\s-]+/u, "").trim()).find(Boolean)?.slice(0, 120) ?? "Brief";

/** A turn of the owner in which the bot changed files itself and gave nothing to workers. Orbit's record of the turn decides, not the model.
 * The checkpoint holds the changed files of a turn, also when the bot changed them with a command. A turn that wrote a brief is a plan, not a job. */
const smallJobIn = Effect.fn("bots.smallJob")(function* (sql: Sql, turn: { readonly run: string; readonly thread: string; readonly project: string; readonly at: string; readonly message: string | null }) {
  if (/^(?:goal-|bot-wake:)/u.test(turn.message ?? "")) return null;
  const [row] = yield* sql<{ text: string | null }>`
    SELECT (SELECT json_extract(m.payload_json, '$.text') FROM orchestration_v2_projection_turn_items m WHERE m.run_id = r.run_id AND m.type = 'user_message' ORDER BY m.ordinal LIMIT 1) AS text
    FROM orchestration_v2_projection_runs r WHERE r.run_id = ${turn.run}
    AND (EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items f WHERE f.run_id = r.run_id AND f.type = 'file_change' AND f.status = 'completed')
      OR (EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items c WHERE c.run_id = r.run_id AND c.type = 'checkpoint' AND json_array_length(c.payload_json, '$.files') > 0)
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items x WHERE x.run_id = r.run_id AND x.type = 'command_execution' AND x.status = 'completed')))
    AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_plans p WHERE p.run_id = r.run_id AND p.kind = 'proposed_plan')
    AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.manager_thread_id = r.thread_id AND g.created_at >= r.requested_at AND g.created_at <= r.completed_at)`;
  if (!row) return null;
  // The first job after a brief is the work of that brief, so it has the same name.
  const [plan] = yield* sql<{ markdown: string | null }>`
    SELECT json_extract(p.payload_json, '$.markdown') AS markdown
    FROM orchestration_v2_projection_plans p JOIN orchestration_v2_projection_runs b ON b.run_id = p.run_id
    WHERE p.thread_id = ${turn.thread} AND p.kind = 'proposed_plan' AND b.completed_at < ${turn.at}
      AND NOT EXISTS (SELECT 1 FROM orbit_small_jobs s WHERE s.thread = p.thread_id AND s.at > b.completed_at AND s.at < ${turn.at})
      AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.manager_thread_id = p.thread_id AND g.created_at > b.completed_at AND g.created_at < ${turn.at})
    ORDER BY b.completed_at DESC LIMIT 1`;
  const title = plan?.markdown ? briefTitle(plan.markdown)
    : ((row.text ?? "").split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 120) ?? "Small job");
  const job: SmallJob = { id: SMALL_JOB + turn.run, title, thread: turn.thread, at: turn.at };
  yield* sql`INSERT OR IGNORE INTO orbit_small_jobs VALUES (${job.id}, ${turn.project}, ${job.thread}, ${job.title}, ${job.at})`;
  return job;
});

interface OpenBrief { readonly id: string; readonly title: string; readonly thread: string; readonly at: string; readonly working: boolean }
/** The newest brief of each chat that waits for Build, or that the bot builds now. A plan for workers is a goal, so it is not here. */
const openBriefsOf = Effect.fn("bots.openBriefs")(function* (sql: Sql, project: string) {
  const rows = yield* sql<{ id: string; markdown: string | null; thread: string; at: string; mode: string | null; running: number }>`
    SELECT p.plan_id AS id, json_extract(p.payload_json, '$.markdown') AS markdown, c.thread, b.completed_at AS at,
      json_extract(t.payload_json, '$.interactionMode') AS mode,
      EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.thread_id = c.thread AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')) AS running
    FROM orbit_bot_chats c JOIN orchestration_v2_projection_threads t ON t.thread_id = c.thread
    JOIN orchestration_v2_projection_plans p ON p.thread_id = c.thread AND p.kind = 'proposed_plan' AND p.status = 'active'
    JOIN orchestration_v2_projection_runs b ON b.run_id = p.run_id AND b.status = 'completed'
    WHERE c.project = ${project} AND t.deleted_at IS NULL AND json_extract(t.payload_json, '$.archivedAt') IS NULL
      AND NOT EXISTS (SELECT 1 FROM orbit_small_jobs s WHERE s.thread = c.thread AND s.at > b.completed_at)
      AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.manager_thread_id = c.thread AND g.created_at > b.completed_at)
    ORDER BY b.completed_at DESC`;
  const seen = new Set<string>();
  return rows.flatMap((row): OpenBrief[] => {
    if (seen.has(row.thread)) return [];
    seen.add(row.thread);
    const working = row.running === 1 && row.mode !== "plan";
    // In Plan, a turn in progress writes the brief again, so nothing waits for the owner then.
    if (!working && (row.running === 1 || row.mode !== "plan")) return [];
    return [{ id: `brief:${row.id}`, title: briefTitle(row.markdown ?? ""), thread: row.thread, at: row.at, working }];
  });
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

/** Plan: the bot finds out what the owner needs before any worker starts. The mode of the chat decides, not the model. */
const PLAN_RULE = [
  "This chat is in Plan. Do not change files, and do not call agent split or run: Orbit refuses them in Plan.",
  "First find out what the owner needs. Read the request, the guide, the project notes and the files that can answer a question. Then ask only what you could not find there. " +
    "Ask at most four questions at a time, in the words of the request, with the question tool when you have one. Give choices when you can, with your recommendation first.",
  "Cover what the request leaves open: the goal and who uses the result; what it must do, and what it must not do; one example of an input and one example of the output the owner expects, " +
    "or a reference they like; limits such as tools, style, cost or time; and how the owner will see that it is done.",
  "Skip what the owner already answered. When the owner leaves a choice to you, choose and say what you chose. Ask again only when an answer opens an important new question.",
  "When nothing important is open, write the brief as your plan, with these parts: Goal, Requirements, Not included, Example input, Example output, Done when. " +
    "Write each line of Done when so that a command can check it, for example \"opens in under 2 seconds\". When only the owner can judge it, say so in that line. " +
    "Name the goal of the guide that the work serves, and any line of the guide that it breaks. Then end your turn. The owner changes the brief or presses Build.",
].join("\n");
/** The bot does a small job itself, so a typing error needs no plan, no approval and no worker. */
const SMALL_RULE =
  "Do a small job yourself, now, in this chat, with no split and no plan. A job is small when all of this is true: the request is clear, it is one change or one lookup, it touches only a few files of this project, " +
  "you can check the result yourself in this turn, and it is easy to undo. Make the change, check it, then say what you changed and how you checked it. " +
  "Give the job to workers when it has separate parts, needs another person to review it, or takes long. " +
  "A job is never small when it deletes data, sends or publishes something, spends money, or changes security, sign-in or the database structure. " +
  "When a small job grows, stop, say what you did, and split the rest. When the owner says \"just do it\", do it yourself. When the owner asks for a plan or a worker, split.";
/** A woken chat works on text from outside, so nothing starts before the owner approves a plan. */
const WOKEN_RULE = "Orbit woke this chat, and the owner did not ask for this work. Do not change anything yourself. Give all work to workers with agent action split.";

/** Build: workers do what the owner agreed to. */
const BUILD_RULE =
  "This chat is in Build. When it has a brief that is more than a small job, build that brief and nothing more: every requirement belongs to a portion, and the instructions of a portion carry the requirements, " +
  "the example input and the example output that it needs. End the answer that starts the build with one `Decided: ...` line for each requirement. " +
  "When there is no brief and the request leaves something important open, ask the owner before you split.";

const brief = (bot: ProjectBot): string =>
  [
    `You are ${bot.name}, the only bot of the project "${bot.projectName}". The owner leads the project and talks with you in many chats. ` +
      "All your chats share the project notes and one job list, so this chat can continue work from another chat.",
    "You plan, check and do small jobs yourself. Workers do the larger work. Answer questions, status and small talk yourself. " +
      "For larger work, call the agent tool with action list, then action split with title (the name of the job) and portions. Any worker may work for you. " +
      "Give each portion clear instructions and criteria, because a worker does not see this chat. Let another worker review important changes. " +
      "Give each portion a proof that the owner can look at: pictures for a page, a check command for code, a file for text or research. " +
      "Orbit shows the proof under the job. Never call a part done when Orbit found no proof for it.",
    bot.ask
      ? "The owner approves each plan before workers start. After split, say the plan in short words and end your turn. "
      : "After split, Orbit checks the plan for risk. A safe plan starts at once, and a risky plan waits for the owner. The answer of split says which. Tell the owner in short words what started or why it waits, then end your turn. " +
        "Describe the work as it is. Never leave out or reword a risky step so that a plan starts.",
    "The results come back to this chat by themselves. Check them against the request, then give the owner one answer. " +
      "Do not start a job that is already open in the job list. If no worker fits, tell the owner which worker is missing. Only the owner adds workers, on the Crew page.",
    bot.rules && `Rules of the owner for this bot:\n${bot.rules}`,
  ].filter(Boolean).join("\n");

/** What the bot gets with a message of the owner. `notes` is the block of project notes for a chat that starts. */
export const botNote = Effect.fn("bots.note")(function* (sql: Sql, bot: ProjectBot, first: boolean, planning: boolean, notes: string) {
  const jobs = (yield* jobsOf(sql, bot.project)).slice(0, JOBS_SHOWN);
  const list = jobs.length
    ? `Jobs of this project now, from Orbit (use this for status, it is newer than any chat):\n${jobs.map(jobLine).join("\n")}`
    : "This project has no jobs of workers yet.";
  const small = (yield* smallJobsOf(sql, bot.project)).map((job) => `- "${job.title}", ${job.at.slice(0, 10)}`);
  const own = small.length ? `Small jobs that you did yourself in the chats of this project, newest first:\n${small.join("\n")}` : "";
  const who = first ? brief(bot) : `You are ${bot.name}. Plan, check and do small jobs. Give larger work to workers with agent action split.`;
  // Plan changes no files, so its own rule is enough there.
  const size = bot.woken ? WOKEN_RULE : planning ? "" : SMALL_RULE;
  // The chat has the guide from its start. Plan reads it again, because the owner may have changed it.
  const guide = first || planning ? yield* guideBlock(sql, bot.project) : "";
  return [who, planning ? PLAN_RULE : BUILD_RULE, size, guide, GUIDE_RULE, list, own, SAVE_RULE].filter(Boolean).join("\n\n") + (first ? notes : "");
});

const NOTE_LINE = /^[\s*_>-]*(Decided|Next)[*_]*:[*_]*\s*(\S.*)$/gimu;
/** The lines of an answer that belong in the project notes. */
export const noteLines = (answer: string): string =>
  [...answer.matchAll(NOTE_LINE)].map(([, kind, text]) => `${kind!.toLowerCase() === "next" ? "Next" : "Decided"}: ${text!.trim()}`).join("\n");

let smallJobsChecked = false;
/** One time for each start: removes briefs that an earlier version saved as jobs, and adds the jobs that it missed. */
const correctSmallJobs = Effect.fn("bots.correctSmallJobs")(function* (sql: Sql) {
  if (smallJobsChecked) return;
  yield* sql`DELETE FROM orbit_small_jobs WHERE id IN (SELECT ${SMALL_JOB} || run_id FROM orchestration_v2_projection_plans WHERE kind = 'proposed_plan' AND run_id IS NOT NULL)`;
  const turns = yield* sql<{ run: string; thread: string; project: string; at: string; message: string | null }>`
    SELECT r.run_id AS run, c.thread, c.project, r.completed_at AS at, json_extract(r.payload_json, '$.userMessageId') AS message
    FROM orbit_bot_chats c JOIN orchestration_v2_projection_runs r ON r.thread_id = c.thread
    WHERE r.status = 'completed' AND r.completed_at <= c.noted
      AND NOT EXISTS (SELECT 1 FROM orbit_bot_wakes w WHERE w.thread = c.thread)
      AND NOT EXISTS (SELECT 1 FROM orbit_small_jobs s WHERE s.id = ${SMALL_JOB} || r.run_id) ORDER BY r.completed_at`;
  for (const turn of turns) yield* smallJobIn(sql, turn);
  smallJobsChecked = true;
});

/** Saves the decisions of finished bot turns. It reads each turn once. A repeat after a crash adds nothing twice. */
export const saveBotNotes = Effect.fn("bots.saveNotes")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  yield* correctSmallJobs(sql);
  const rows = yield* sql<{ run: string; thread: string; project: string; at: string; message: string | null; answer: string | null }>`
    SELECT r.run_id AS run, c.thread, c.project, r.completed_at AS at, json_extract(r.payload_json, '$.userMessageId') AS message,
      (SELECT json_extract(a.payload_json, '$.text') FROM orchestration_v2_projection_turn_items a
       WHERE a.run_id = r.run_id AND a.type = 'assistant_message' AND a.status = 'completed'
       AND coalesce(json_extract(a.payload_json, '$.phase'), 'final_answer') = 'final_answer' ORDER BY a.ordinal DESC LIMIT 1) AS answer
    FROM orbit_bot_chats c JOIN orchestration_v2_projection_runs r ON r.thread_id = c.thread
    WHERE r.status = 'completed' AND r.completed_at > c.noted ORDER BY r.completed_at LIMIT 20`;
  for (const row of rows) {
    const note = noteLines(row.answer ?? "");
    if (note) yield* saveProjectNote(ProjectId.make(row.project), note);
    // A chat that Orbit woke reads text from outside, so it proposes nothing.
    const woken = (yield* sql`SELECT 1 FROM orbit_bot_wakes WHERE thread = ${row.thread}`).length > 0;
    if (!woken) yield* proposeGuide(sql, row.project, row.thread, row.answer ?? "");
    const answer = woken ? "" : (row.answer ?? "");
    const learned = { preferences: learnedLines(answer), lessons: lessonLines(answer), skills: skillLines(answer), helpers: helperLessons(answer), job: yield* answeredJob(sql, row.thread, row.message) };
    const isNew = learned.preferences.length + learned.lessons.length + learned.skills.length + learned.helpers.length > 0;
    const small = woken ? null : yield* smallJobIn(sql, row);
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const bot = (isNew || small) && Option.isSome(config) ? yield* botOf(sql, row.project) : null;
    if (bot && Option.isSome(config)) {
      yield* Effect.try({ try: () => {
        if (small) recordJob(config.value.stateDir, bot, smallRecord(small, bot.project));
        proposeLearned(config.value.stateDir, bot, learned);
      }, catch: (cause) => String(cause) }).pipe(
        managerRegistryLock.withPermit,
        Effect.catch((error) => Effect.logWarning("learned preference not kept", error)),
      );
    }
    yield* sql`UPDATE orbit_bot_chats SET noted = ${row.at} WHERE thread = ${row.thread}`;
  }
});

/** The note of a finished job: its name, then what each worker returned. */
export const finishedNote = Effect.fn("bots.finishedNote")(function* (goal: Goal, chat: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const [job] = yield* sql<{ title: string }>`SELECT title FROM orbit_bot_jobs WHERE goal = ${goal.goalTaskId}`;
  const first = (text: string | null | undefined) => (text ?? "").split("\n").map((line) => line.replace(/^[#>*\s-]+/u, "").trim()).find(Boolean)?.slice(0, 200) ?? "";
  return [`Finished: ${job?.title || chat}`, ...goal.portions.map((part) => `- ${part.agentName}, ${part.title}. ${part.proved?.state === "missing" ? "No proof. " : ""}${first(part.result)}`.trim())].join("\n");
});

/** Counts a finished or stopped job for the lead of its project, and gives the text that asks the bot what it learned. */
export const learnFromJob = Effect.fn("bots.learnFromJob")(function* (goal: Goal, project: string, chat: string) {
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config) || !isBotGoal(goal)) return "";
  const sql = yield* SqlClient.SqlClient;
  const bot = yield* botOf(sql, project);
  if (!bot) return "";
  const [job] = yield* sql<{ title: string }>`SELECT title FROM orbit_bot_jobs WHERE goal = ${goal.goalTaskId}`;
  const record = jobRecord(goal, project, job?.title || chat, DateTime.formatIso(yield* DateTime.now), yield* usedLessons(sql, goal.goalTaskId));
  const helpers = yield* Effect.try({ try: () => recordJob(config.value.stateDir, bot, record, goal.portions), catch: (cause) => String(cause) }).pipe(managerRegistryLock.withPermit);
  // A chat that Orbit woke reads text from outside, so it proposes nothing.
  const woken = (yield* sql`SELECT 1 FROM orbit_bot_wakes WHERE thread = ${goal.managerThreadId}`).length > 0;
  return woken ? "" : jobLesson(record, helpers);
}, Effect.catchCause((cause) => Effect.logWarning("the result of a job was not counted", cause).pipe(Effect.as(""))));

const Request = Schema.Struct({
  action: Schema.Literals(["list", "save", "chat", "guide", "rate"]),
  job: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  rating: Schema.optional(Schema.Literals(["good", "fix", "none"])),
  op: Schema.optional(Schema.Literals(["add", "keep", "drop"])),
  kind: Schema.optional(Schema.Literals(GUIDE_KINDS)),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(GUIDE_LINE_MAX))),
  line: Schema.optional(Schema.Int),
  project: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  thread: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  name: Schema.optional(Schema.String.check(Schema.isMaxLength(NAME_MAX))),
  rules: Schema.optional(Schema.String.check(Schema.isMaxLength(RULES_MAX))),
  ask: Schema.optional(Schema.Boolean),
  retry: Schema.optional(Schema.Boolean),
  pulls: Schema.optional(Schema.Boolean),
  issues: Schema.optional(Schema.Boolean),
  morning: Schema.optional(Schema.String.check(Schema.isPattern(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/))),
});
type SavedRules = { readonly project: string; readonly pulls: number; readonly issues: number; readonly morning: string; readonly looked: number | null; readonly problem: string };
const toRules = (row: SavedRules | undefined): WakeRules =>
  row ? { pulls: row.pulls === 1, issues: row.issues === 1, morning: row.morning, looked: row.looked, problem: row.problem } : NO_WAKES;

const twoDigits = (value: number) => String(value).padStart(2, "0");
/** The day and the time on the clock of this Mac. */
export const localClock = (now: number) => {
  const { year, month, day, hour, minute } = DateTime.toParts(DateTime.setZone(DateTime.makeUnsafe(now), DateTime.zoneMakeLocal()));
  return { day: `${year}-${twoDigits(month)}-${twoDigits(day)}`, time: `${twoDigits(hour)}:${twoDigits(minute)}` };
};

const saveRules = Effect.fn("bots.saveRules")(function* (sql: Sql, project: string, input: { readonly pulls?: boolean | undefined; readonly issues?: boolean | undefined; readonly morning?: string | undefined }) {
  if (input.pulls === undefined && input.issues === undefined && input.morning === undefined) return;
  const [row] = yield* sql<SavedRules>`SELECT * FROM orbit_bot_wake_rules WHERE project = ${project}`;
  const old = toRules(row);
  const next = { pulls: input.pulls ?? old.pulls, issues: input.issues ?? old.issues, morning: input.morning ?? old.morning };
  // A rule that starts again must not report what happened while it was off.
  if (next.pulls !== old.pulls) yield* sql`DELETE FROM orbit_bot_seen WHERE project = ${project} AND (key = 'pulls' OR key LIKE 'pull:%')`;
  if (next.issues !== old.issues) yield* sql`DELETE FROM orbit_bot_seen WHERE project = ${project} AND key = 'issues'`;
  // A time that has passed today starts tomorrow.
  if (next.morning !== old.morning) {
    const clock = localClock(yield* Clock.currentTimeMillis);
    yield* sql`DELETE FROM orbit_bot_seen WHERE project = ${project} AND key LIKE 'morning-%'`;
    if (next.morning && clock.time >= next.morning) yield* sql`INSERT INTO orbit_bot_seen VALUES (${project}, 'morning-day', ${clock.day})`;
  }
  yield* sql`INSERT OR REPLACE INTO orbit_bot_wake_rules VALUES (${project}, ${next.pulls ? 1 : 0}, ${next.issues ? 1 : 0}, ${next.morning}, NULL, '')`;
});

export const botRequest = Effect.fn("bots.request")(function* (input: Omit<typeof Request.Type, "action"> & { readonly action: Exclude<(typeof Request.Type)["action"], "guide" | "rate"> }) {
  const sql = yield* SqlClient.SqlClient;
  yield* setup(sql);
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const isScratch = Option.isSome(config) ? scratchCheck(config.value.baseDir) : () => false;
  const all = (yield* projects(sql)).filter(({ root }) => !isScratch(root));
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
      // The default name is not saved, so it follows the name of the project. The name of the bot never changes the project.
      const name = next.name === defaultName(bot.projectName) ? "" : next.name;
      yield* sql`INSERT OR REPLACE INTO orbit_bots VALUES (${bot.project}, ${name}, ${next.rules}, ${next.ask ? ASK_ALWAYS : 0}, ${next.retry ? 1 : 0})`;
      yield* saveRules(sql, bot.project, input);
    }
  }
  const saved = new Map((yield* sql<Saved>`SELECT * FROM orbit_bots`).map((row) => [row.project, row]));
  const chats = yield* sql<{ thread: string; project: string }>`SELECT thread, project FROM orbit_bot_chats`;
  const rules = new Map((yield* sql<SavedRules>`SELECT * FROM orbit_bot_wake_rules`).map((row) => [row.project, row]));
  const { day } = localClock(yield* Clock.currentTimeMillis);
  const wakes = yield* sql<{ project: string; count: number }>`SELECT project, count(*) AS count FROM orbit_bot_wakes WHERE day = ${day} GROUP BY project`;
  const held = yield* heldPlans(sql);
  const ratings = Option.isNone(config) ? new Map<string, JobRating>() : yield* Effect.try({ try: () => jobRatings(config.value.stateDir), catch: (cause) => String(cause) }).pipe(
    Effect.catch((error) => Effect.logWarning("job ratings not read", error).pipe(Effect.as(new Map<string, JobRating>()))),
  );
  // The newest run of a part wins.
  const workChats = new Map((yield* sql<{ task: string; thread: string }>`SELECT task_id AS task, thread_id AS thread FROM task_runs ORDER BY started_at`)
    .map((row) => [row.task, row.thread]));
  return {
    bots: yield* Effect.forEach(all, (project) =>
      Effect.all([jobsOf(sql, project.id), guideOf(sql, project.id), smallJobsOf(sql, project.id), openBriefsOf(sql, project.id)]).pipe(
        Effect.map(([jobs, guide, small, briefs]) => ({
          ...toBot(project, saved.get(project.id)),
          guide,
          chats: chats.filter((chat) => chat.project === project.id).map((chat) => chat.thread),
          wake: { ...toRules(rules.get(project.id)), perDay: WAKES_PER_DAY,
            today: wakes.find((row) => row.project === project.id)?.count ?? 0 },
          small: [
            ...briefs.map((job) => ({
              id: job.id, title: job.title, thread: job.thread, status: job.working ? "approved" as const : "proposed" as const, open: true, updated: job.at, rating: null, parts: [],
            })),
            ...small.map((job) => ({
              id: job.id, title: job.title, thread: job.thread, status: "approved" as const, open: false, updated: job.at, rating: ratings.get(job.id) ?? null, parts: [],
            })),
          ],
          jobs: jobs.map((job) => ({
            id: job.id, title: job.title, thread: job.thread, status: job.status, open: isOpen(job), updated: job.updated, risks: held.get(job.id) ?? [], rating: ratings.get(job.id) ?? null,
            parts: job.parts.map((part) => ({
              agent: part.agentId, name: part.agentName, title: part.title, state: part.dispatchState ?? null,
              thread: (part.startedTaskId && workChats.get(part.startedTaskId)) || null,
              proof: part.proof ?? null, proved: part.proved ?? null, reviewed: part.execution?.evidence === "reviewed",
              retrying: part.dispatchError?.startsWith(PROJECT_BOT_RETRY) ?? false,
            })),
          })),
        })),
      )),
  };
});

/** Saves the rating of the owner for a finished job. Gives the reason when it is refused, or an empty text. */
const rateRequest = Effect.fn("bots.rate")(function* (input: Pick<typeof Request.Type, "project" | "job" | "rating">) {
  const sql = yield* SqlClient.SqlClient;
  const bot = yield* botOf(sql, input.project ?? "");
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const rating = input.rating === "none" || !input.rating ? null : input.rating;
  const save = (owner: ProjectBot, record: JobRecord, portions: ReadonlyArray<GoalPortion>) =>
    Effect.try({ try: () => rateJob(stateDir, owner, record, rating, portions), catch: (cause) => String(cause) }).pipe(
      managerRegistryLock.withPermit, Effect.as(""),
      Effect.catch((error) => Effect.logWarning("a job rating was not saved", error).pipe(Effect.as("The rating was not saved. Try again."))),
    );
  if (bot && input.rating && input.job?.startsWith(SMALL_JOB)) {
    const small = (yield* smallJobsOf(sql, bot.project)).find(({ id }) => id === input.job);
    return small ? yield* save(bot, smallRecord(small, bot.project), []) : "This job is not available. Refresh the list.";
  }
  const job = bot ? (yield* jobsOf(sql, bot.project)).find(({ id }) => id === input.job) : undefined;
  if (!bot || !job || !input.rating) return "This job is not available. Refresh the list.";
  if (job.status !== "approved" || job.parts.some((part) => part.dispatchState !== "completed")) return "Rate a job after all its parts are done.";
  const record = jobRecord({ goalTaskId: job.id, portions: job.parts }, bot.project, job.title, job.updated, yield* usedLessons(sql, job.id));
  return yield* save(bot, record, job.parts);
});

export const projectBotRoute = HttpRouter.add("POST", "/api/rag/project-bots", Effect.gen(function* () {
  yield* authenticateRawRouteWithScope(AuthEnvironmentMaintainScope, true, AuthOrchestrationOperateScope);
  if (!desktopHost) return HttpServerResponse.empty({ status: 404 });
  const { action, ...fields } = yield* HttpServerRequest.schemaBodyJson(Request);
  if (action === "guide") {
    const sql = yield* SqlClient.SqlClient;
    const bot = yield* botOf(sql, fields.project ?? "");
    const problem = bot ? yield* changeGuide(sql, bot.project, fields) : "This project is not available. Refresh the list.";
    if (problem) return HttpServerResponse.jsonUnsafe({ error: problem }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (action === "rate") {
    const problem = yield* rateRequest(fields);
    if (problem) return HttpServerResponse.jsonUnsafe({ error: problem }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const reply = yield* botRequest(action === "guide" || action === "rate" ? { action: "list" } : { ...fields, action });
  return HttpServerResponse.jsonUnsafe(reply ?? { error: "This project is not available. Refresh the list." },
    { status: reply ? 200 : 400, headers: { "Cache-Control": "no-store" } });
}));
