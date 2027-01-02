// @effect-diagnostics nodeBuiltinImport:off - A plain hash gives a short name to a line of text.
// Does a lesson help? A bot names the lessons that a plan uses. Then the rating of the owner and the trouble that Orbit counted say how those jobs went.
// The score is made from the job records each time and is never saved, so a changed rating changes it at once.
import { createHash } from "node:crypto";

import { type JobRecord, troubleKinds } from "./ManagerGrowth.ts";

/** Jobs that must go badly before a lesson rests. One or two bad jobs can have another cause. */
const BAD_MAX = 3;

/** A short name for a lesson, made from its words. A lesson with new words is a new lesson and starts without a score. */
export const lessonCode = (line: string): string => createHash("sha256").update(line.trim().toLowerCase()).digest("hex").slice(0, 6);

interface Learner {
  readonly lessons?: ReadonlyArray<string>;
  readonly jobs?: ReadonlyArray<JobRecord>;
  /** For the code of a lesson: the kinds of trouble in the job that taught it. */
  readonly lessonKinds?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** The codes of lessons that the owner wants to keep, whatever the score is. */
  readonly keptLessons?: ReadonlyArray<string>;
}
export interface LessonScore {
  readonly line: string; readonly code: string;
  /** Jobs whose plan used the lesson. A job that is not good and not bad has no rating yet. */
  readonly used: number; readonly good: number; readonly bad: number;
  /** In how many of the bad jobs the trouble came back that taught the lesson. */
  readonly again: number;
  /** The lesson went badly too often, so the bot does not get it any more. */
  readonly resting: boolean;
}

export const lessonScores = (bot: Learner): LessonScore[] =>
  (bot.lessons ?? []).map((line) => {
    const code = lessonCode(line);
    const kinds = bot.lessonKinds?.[code] ?? [];
    const jobs = (bot.jobs ?? []).filter((job) => job.used?.includes(code));
    const isAgain = (job: JobRecord) => troubleKinds(job.trouble).some((kind) => kinds.includes(kind));
    const again = jobs.filter(isAgain).length;
    const good = jobs.filter((job) => job.rating === "good" && !isAgain(job)).length;
    const bad = jobs.filter((job) => job.rating === "fix" || isAgain(job)).length;
    return { line, code, used: jobs.length, good, bad, again, resting: bad >= BAD_MAX && bad > good && !bot.keptLessons?.includes(code) };
  });

/** The lessons for the prompt of a bot, each with its code. */
export function lessonsText(bot: Learner): string {
  const scores = lessonScores(bot);
  const active = scores.filter((score) => !score.resting);
  const resting = scores.filter((score) => score.resting);
  return [
    ...(active.length ? ["Lessons from your jobs. Follow them. The code in front names the lesson:", ...active.map(({ code, line }) => `- [${code}] ${line}`)] : []),
    ...(resting.length ? ["Lessons that did not help. Do not follow them. Write a better one only when a job shows what works:", ...resting.map(({ line }) => `- ${line}`)] : []),
  ].join("\n");
}
