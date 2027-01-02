// Which plans may start before the owner sees them. The code decides, not the bot: a bot that could call its own plan safe would not need an owner.
// The check reads the words of the plan, so it cannot know everything that a worker will do. It waits when it is not sure,
// and a worker of a plan that started by itself gets a rule to stop before a risky step.
import { thisComputer } from "../desktopHost.ts";
import type { GoalPortion } from "@orbit/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

type Sql = SqlClient.SqlClient;

/** A larger plan costs more and is harder to undo. */
const PARTS_MAX = 5;

const RISKS: ReadonlyArray<readonly [reason: string, words: RegExp]> = [
  ["It may delete or overwrite something", /\b(?:delet\w*|eras(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|purg(?:e|es|ed|ing)|truncat\w*|destroy\w*|overwrit\w*|drop(?:s|ped|ping)?\s+(?:the\s+)?(?:table|column|database|index)\w*|remov(?:e|es|ed|ing)\s+(?:all|every|the\s+(?:old|data|folder|director|database|user|account|file))\w*|rm\s+-\w+|reset\s+--hard|clean\s+-\w*f\w*)/iu],
  ["It may send or publish something", /\b(?:publish\w*|deploy\w*|releas(?:e|es|ed|ing)|upload\w*|push(?:es|ed|ing)?|merg(?:e|es|ed|ing)|send(?:s|ing)?|sent|e-?mail\w*|sms|tweet\w*|submit\w*|notif(?:y|ies|ied)|go(?:es|ing)?\s+live|post(?:s|ed|ing)?\s+(?:it|this|them|to|on)|pull\s+requests?|webhooks?|telegram|whatsapp|slack)\b/iu],
  ["It may spend or move money", /\b(?:pay|pays|paying|paid|payments?|purchas\w*|buy(?:s|ing)?|billing|invoic\w*|refund\w*|subscri(?:be|ption)\w*|esewa|khalti|fonepay|stripe|paypal)\b/iu],
  ["It touches security or sign-in", /\b(?:passwords?|passcodes?|secrets?|credentials?|tokens?|api[\s_-]?keys?|private\s+keys?|auth|oauth|authenti\w*|authori[sz]\w*|log[\s-]?ins?|sign[\s-]?(?:in|up)s?|permissions?|encrypt\w*|decrypt\w*|certificates?|firewall|security|otp)\b|\.env\b/iu],
  ["It changes the database or live data", /\b(?:database|schema|migrat\w*|production|prod|live\s+(?:data|server|site|users?)|alter\s+table)\b/iu],
  [`It installs or changes something on ${thisComputer}`, /\b(?:install\w*|uninstall\w*|upgrad(?:e|es|ed|ing)|dependenc(?:y|ies)|sudo|chmod|chown|brew|winget|choco|apt|apt-get|dnf|pacman|systemctl|launchd|cron\w*|system\s+settings|force[\s-]push|rebas(?:e|es|ed|ing)|git\s+history)\b/iu],
];

/** "Do not delete files" makes a plan safer, so the word right after the "not" does not count. Only that one word goes. */
const withoutBans = (text: string): string => text.replace(/\b(?:do not|don['’]t|must not|never|without)\s+[\p{L}-]+/giu, " ");

const FOLDER = process.platform === "darwin"
  ? /(?:^|[\s"'`(=])(~\/[^\s"'`)]*|\.\.\/[^\s"'`)]*|\/(?:Users|Applications|Library|System|private|etc|var|usr|opt|tmp|bin|Volumes)(?:\/[^\s"'`)]*)?)/gu
  // "/home" alone is often the page of a website, so it needs a folder after it.
  : /(?:^|[\s"'`(=])(~[\\/][^\s"'`)]*|\.\.[\\/][^\s"'`)]*|[A-Za-z]:[\\/][^\s"'`)]*|\\\\[^\s"'`)]+|\/(?:home|root|Users|mnt|media|srv)\/[^\s"'`)]+|\/(?:etc|var|usr|opt|tmp|bin)(?:\/[^\s"'`)]*)?)/gu;
/** Windows takes both slashes and does not look at the case of a name. */
const plainPath = (path: string): string => (process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path);
const isInside = (path: string, folder: string): boolean => {
  const name = plainPath(path);
  const root = plainPath(folder);
  return root !== "" && !name.split("/").includes("..") && (name === root || name.startsWith(`${root}/`));
};

const textOf = (part: GoalPortion): string =>
  [part.title, part.instructions, ...(part.criteria ?? []), ...(part.outputs ?? []), part.proof?.how ?? ""].join("\n");

/** Why a plan must wait for the owner. An empty list means that it may start. `roots` are the folders of the project. */
export function planRisks(title: string, parts: ReadonlyArray<GoalPortion>, roots: ReadonlyArray<string>): string[] {
  const text = [title, ...parts.map(textOf)].join("\n");
  const counted = withoutBans(text);
  const letters = text.match(/\p{L}/gu) ?? [];
  const foreign = letters.filter((letter) => !/\p{Script=Latin}/u.test(letter)).length;
  const folders = [...text.matchAll(FOLDER)].map(([, path]) => path!.replace(/[.,;:]+$/u, ""));
  return [
    ...RISKS.filter(([, words]) => words.test(counted)).map(([reason]) => reason),
    ...(folders.some((path) => !roots.some((root) => isInside(path, root))) ? ["It names a folder outside this project"] : []),
    ...(parts.length > PARTS_MAX ? [`It is a large plan with ${parts.length} parts`] : []),
    ...(letters.length === 0 || foreign / letters.length > 0.1 ? ["It is not in English, so Orbit cannot check it"] : []),
  ];
}

// One row for each plan of a bot: what Orbit found, and if the plan started without the owner.
const setup = (sql: Sql) => sql`CREATE TABLE IF NOT EXISTS orbit_plan_risks (goal TEXT PRIMARY KEY, reasons TEXT NOT NULL, started INTEGER NOT NULL)`;
const read = (reasons: string): string[] => reasons.split("\n").filter(Boolean);

/**
 * Saves the check of a plan and gives all its reasons. A plan that was held once keeps its reasons, so a bot cannot start it with other words.
 * `ask` is true when the owner wants to see every plan of this bot.
 */
export const checkPlan = Effect.fn("planRisk.check")(function* (sql: Sql, goal: string, found: ReadonlyArray<string>, ask: boolean) {
  yield* setup(sql);
  const [old] = yield* sql<{ reasons: string }>`SELECT reasons FROM orbit_plan_risks WHERE goal = ${goal}`;
  const reasons = [...new Set([...read(old?.reasons ?? ""), ...found])];
  yield* sql`INSERT OR REPLACE INTO orbit_plan_risks VALUES (${goal}, ${reasons.join("\n")}, ${ask || reasons.length > 0 ? 0 : 1})`;
  return reasons;
});

/** The reasons of each plan that Orbit held. */
export const heldPlans = Effect.fn("planRisk.held")(function* (sql: Sql) {
  yield* setup(sql);
  const rows = yield* sql<{ goal: string; reasons: string }>`SELECT goal, reasons FROM orbit_plan_risks WHERE reasons <> ''`;
  return new Map(rows.map((row) => [row.goal, read(row.reasons)]));
});

const UNSEEN_RULE =
  "\n\nThe owner did not see this plan before it started, because it looked safe. Keep it safe: change files only in this project. Do not delete data, send or publish anything, spend money, " +
  "install software, or change security, sign-in or the database structure. When the task needs one of these, do not do that step. Finish the rest, and say in your result which step needs the owner.";

/** The extra rule for a worker of a plan that started without the owner, or an empty text. */
export const unseenRule = Effect.fn("planRisk.unseenRule")(function* (sql: Sql, goal: string) {
  yield* setup(sql);
  return (yield* sql`SELECT 1 FROM orbit_plan_risks WHERE goal = ${goal} AND started = 1`).length > 0 ? UNSEEN_RULE : "";
});
