// How a bot grows: what each job showed, and the lessons and skills that the bot writes. Orbit counts the results.
// A bot uses its own lessons and skills at once, and the owner can remove them. A skill for other bots waits for the owner, so one bad line cannot spread.
import type { Goal, GoalPortion } from "@orbit/contracts";

/** What Orbit saw in one job. The code writes it, not the model. */
export interface JobRecord {
  goal: string; project: string; title: string; at: string;
  /** All parts returned. */
  done: boolean;
  /** What went wrong on the way, also when a later try fixed it. */
  trouble: string[];
  /** What the owner said about the finished job. Absent when the owner has not rated it. */
  rating?: JobRating;
  /** The codes of the lessons that the plan used (LessonScore.ts). */
  used?: string[];
}
export type JobRating = "good" | "fix";

/** A way of working that a bot wrote from experience. `for` holds the bots that use it, or null for every bot. */
export interface ManagerSkill {
  id: string; name: string; when: string; steps: string;
  by: string; for: string[] | null;
  state: "waiting" | "kept" | "dropped";
}

export const LESSONS_MAX = 30;
/** Skills go into prompts with their steps, so one bot uses only a few. */
export const SKILLS_MAX = 12;
export const JOBS_MAX = 40;
const TROUBLE_MAX = 12;
const SHOWN = 5;

const KINDS = { stopped: "stopped and needed help", noProof: "returned with no proof", failed: "failed its check", again: "needed a second try", moved: "moved to another worker" } as const;
/** What kind of trouble a job had, without the names of its parts. */
export const troubleKinds = (trouble: ReadonlyArray<string>): string[] => Object.values(KINDS).filter((kind) => trouble.some((line) => line.endsWith(kind)));

const partTrouble = (part: GoalPortion): string[] => {
  const run = part.execution;
  // A stop of the owner is not a failure.
  const stopped = part.dispatchState === "needs_attention" && !/assignment was stopped|owner stopped/i.test(part.dispatchError ?? "");
  return [
    stopped && KINDS.stopped,
    part.proved?.state === "missing" && KINDS.noProof,
    run?.evidence === "failed" && KINDS.failed,
    (run?.resumed || run?.correction) && KINDS.again,
    (part.previousAssignments?.length ?? 0) > 0 && KINDS.moved,
  ].filter(Boolean).map((line) => `"${part.title.slice(0, 80)}" (${part.agentName}) ${line}`);
};

export const jobRecord = (goal: Pick<Goal, "goalTaskId" | "portions">, project: string, title: string, at: string, used: string[] = []): JobRecord => ({
  goal: goal.goalTaskId, project, title: title.slice(0, 120), at,
  done: goal.portions.every((part) => part.dispatchState === "completed"),
  trouble: goal.portions.flatMap(partTrouble),
  ...(used.length ? { used } : {}),
});

/** The part of a job that one helper did, or null when it did no part. Only its own trouble counts for it. */
export function helperRecord(record: JobRecord, portions: ReadonlyArray<GoalPortion>, agent: string): JobRecord | null {
  const own = portions.filter((part) => part.agentId === agent);
  const left = portions.filter((part) => part.agentId !== agent && part.previousAssignments?.some((before) => before.agentId === agent));
  if (own.length + left.length === 0) return null;
  return {
    ...record,
    done: own.every((part) => part.dispatchState === "completed"),
    // A part that came from another worker is the trouble of that worker.
    trouble: [...own.flatMap(partTrouble).filter((line) => !line.endsWith(KINDS.moved)), ...left.map((part) => `"${part.title.slice(0, 80)}" ${KINDS.moved}`)],
  };
}

/** The start of the id of a small job, which the bot did itself. The rest is the id of its turn. */
export const SMALL_JOB = "small:";

/** Adds the record of a job. A later record of the same job keeps the trouble and the rating that came before it. */
export function withRecord(jobs: ReadonlyArray<JobRecord>, next: JobRecord): JobRecord[] {
  const before = jobs.find((job) => job.goal === next.goal);
  const trouble = [...new Set([...(before?.trouble ?? []), ...next.trouble])].slice(0, TROUBLE_MAX);
  const all = [...jobs.filter((job) => job.goal !== next.goal), { ...next, trouble, ...(before?.rating ? { rating: before.rating } : {}) }];
  // Many small jobs must not push out the large ones.
  const isSmall = (job: JobRecord) => job.goal.startsWith(SMALL_JOB);
  const kept = new Set([...all.filter(isSmall).slice(-JOBS_MAX), ...all.filter((job) => !isSmall(job)).slice(-JOBS_MAX)]);
  return all.filter((job) => kept.has(job));
}

/** Only the owner can say that a job was good. A job without a rating is not a success and not a failure. */
export const countRatings = (jobs: ReadonlyArray<JobRecord>) => ({
  total: jobs.length,
  good: jobs.filter((job) => job.rating === "good").length,
  fix: jobs.filter((job) => job.rating === "fix").length,
});

/** The results of a bot for its prompt. Titles stay in their own project. */
export function resultsText(jobs: ReadonlyArray<JobRecord>, project: string): string {
  if (jobs.length === 0) return "";
  const trouble = jobs.filter((job) => job.project === project && (job.trouble.length > 0 || job.rating === "fix")).slice(-SHOWN)
    .map((job) => `- ${job.title}: ${[...(job.rating === "fix" ? ["the owner said it needs a fix"] : []), ...job.trouble.slice(0, 3)].join("; ")}`);
  const { total, good, fix } = countRatings(jobs);
  return [
    `Your last ${total} jobs, rated by the owner: ${good} good, ${fix} needed a fix, ${total - good - fix} not rated. A job that is not rated is not a success.`,
    ...(trouble.length ? ["Trouble in this project. Plan so that it does not happen again:", ...trouble] : []),
  ].join("\n");
}

export const GROWTH_RULE = [
  "Before you split work, check your lessons, your skills and the trouble of earlier jobs. Put each one that applies into the instructions or the criteria of the portion, because a worker does not see them. " +
    "Give the codes of the lessons that the plan really uses in `lessons` of the split. Orbit scores them with the result, so never name a lesson that the plan does not use.",
  "Learn by yourself. When the owner corrects you, or a result shows what to do differently next time, end your answer with one line `Lesson: ...`. Say what to do, not what went wrong.",
  "When a way of working succeeded and will help again, end your answer with one line `Skill for me: <name> | When: <when to use it> | Steps: <the steps>`. " +
    "Write `Skill for all:` when every bot can use it, or `Skill for <name of a bot>:` when it fits that bot.",
  "Write only what the work showed, and nothing that you already have. Say what to do and when, so that it can be checked. \"Be careful\" is not a lesson. " +
    "Your own lessons and skills work from the next message. A skill for another bot waits for the owner. Never put a project name, a file, a person or a secret in these lines.",
].join("\n");

/** What the bot gets with the results of a job. */
export const jobLesson = (record: JobRecord, helpers: ReadonlyArray<string> = []): string =>
  `\n\nWhat Orbit counted in this job: ${record.trouble.length ? record.trouble.join("; ") : "no trouble"}.\n` +
  "After your answer to the owner, think about why it went this way. If it teaches something for later jobs, add at most one `Lesson: ...` line, and at most one `Skill for me: <name> | When: ... | Steps: ...` line " +
  "(`for all`, or for a bot by name, when it helps others). Add nothing when there is nothing new." +
  (helpers.length ? `\nThese helpers of the project did parts of this job: ${helpers.join(", ")}. When the work of a helper shows what that helper must do differently, or what worked, add one \`Lesson for <name>: ...\` line for it.` : "");

const PER_TURN = 2;
const LESSON_LINE = /^[\s*_>-]*Lesson[*_]*:[*_]*\s*(\S.*)$/gimu;
export const lessonLines = (answer: string): string[] =>
  [...answer.matchAll(LESSON_LINE)].map(([, line]) => line!.trim()).filter((line) => line.length <= 200).slice(0, PER_TURN);

/** What the lead says that a helper learned from its own part of a job. */
export interface HelperLesson { readonly name: string; readonly line: string }
const HELPER_LESSON = /^[\s*_>-]*Lesson for ([^:|\n]{1,60}?)[*_]*:[*_]*\s*(\S.*)$/gimu;
export const helperLessons = (answer: string): HelperLesson[] =>
  [...answer.matchAll(HELPER_LESSON)].map(([, name, line]) => ({ name: name!.replace(/^@/u, "").trim(), line: line!.trim() })).filter(({ line }) => line.length <= 200).slice(0, 5);

export interface SkillDraft { readonly target: string; readonly name: string; readonly when: string; readonly steps: string }
const SKILL_LINE = /^[\s*_>-]*Skill for ([^:|\n]{1,60}?)[*_]*:[*_]*\s*([^|\n]+)\|\s*When:\s*([^|\n]+)\|\s*Steps:\s*(\S.*)$/gimu;
export const skillLines = (answer: string): SkillDraft[] =>
  [...answer.matchAll(SKILL_LINE)]
    .map(([, target, name, when, steps]) => ({ target: target!.trim(), name: name!.trim(), when: when!.trim(), steps: steps!.trim() }))
    .filter(({ name, when, steps }) => name && when && name.length <= 60 && when.length <= 200 && steps.length <= 600)
    .slice(0, PER_TURN);
