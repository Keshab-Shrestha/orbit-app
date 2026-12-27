import type { AgentUsage, SoulVersion, TaskDetail } from "../helpersTypes";
import type { Task } from "../types";

// Fictional data for the Agents and Board pages. Cedar studio is the made-up team.

const task = (
  fields: Pick<Task, "id" | "title" | "state" | "agentId" | "createdAt" | "updatedAt"> &
    Partial<Task>,
): Task => ({ detail: "", labels: [], planId: null, parentId: null, rating: null, ratingNote: null, ...fields });

/** Eight tasks, at least one per lane. Some have long texts. */
export const taskFixtures: ReadonlyArray<Task> = [
  task({
    id: "task-1",
    title: "Draft the November newsletter",
    detail:
      "Use the three items from the notes folder. Keep it under 500 words and link the long read.",
    agentId: "agent-quill",
    state: "running",
    labels: ["newsletter", "writing"],
    planId: "plan-1",
    createdAt: "2026-11-13T07:10:00Z",
    updatedAt: "2026-11-13T08:10:00Z",
  }),
  task({
    id: "task-2",
    title: "Fix the broken footer links on the Cedar site",
    detail:
      "Three links return 404 after the rename. Reproduce first, then fix. Checkpoint every edit.",
    agentId: "agent-tinker",
    state: "failed",
    labels: ["site"],
    planId: "plan-3",
    rating: 2,
    ratingNote: "Two of the three links still returned 404.",
    createdAt: "2026-11-12T15:00:00Z",
    updatedAt: "2026-11-13T06:55:00Z",
  }),
  task({
    id: "task-3",
    parentId: "task-1",
    title: "Approve: send the invoice reminder to four clients",
    detail: "Draft is ready. Needs your yes before it goes out.",
    agentId: "agent-moss",
    state: "needs-you",
    labels: ["billing"],
    createdAt: "2026-11-13T08:05:00Z",
    updatedAt: "2026-11-13T08:05:00Z",
  }),
  task({
    id: "task-4",
    title: "Compare three tile suppliers for the studio floor",
    agentId: "agent-kame",
    state: "held",
    labels: ["research"],
    createdAt: "2026-11-11T10:00:00Z",
    updatedAt: "2026-11-12T10:00:00Z",
  }),
  task({
    id: "task-5",
    parentId: "task-1",
    title: "Summarise last week's chats into five facts",
    detail: "Keep only facts that will still be true next month.",
    agentId: "agent-sid",
    state: "done",
    labels: ["memory"],
    rating: 4,
    createdAt: "2026-11-09T09:00:00Z",
    updatedAt: "2026-11-09T09:20:00Z",
  }),
  task({
    id: "task-6",
    title: "Book the photographer for the spring lookbook",
    detail: "Two quotes are in. Pick one, ask for a date in the first week of March.",
    agentId: null,
    state: "queued",
    labels: ["lookbook", "booking"],
    createdAt: "2026-11-13T08:12:00Z",
    updatedAt: "2026-11-13T08:12:00Z",
  }),
  task({
    id: "task-7",
    title:
      "Choose between the two lookbook layouts, the grid with captions or the full-bleed single column, before the printer deadline on Friday",
    detail: "Both mock-ups are in the drafts folder. Quill prefers the grid. Your call.",
    agentId: "agent-sid",
    state: "needs-you",
    labels: ["lookbook"],
    createdAt: "2026-11-13T06:30:00Z",
    updatedAt: "2026-11-13T07:50:00Z",
  }),
  task({
    id: "task-8",
    title: "Match October receipts to the bank export",
    detail: "Flag anything over 200 euro with no receipt.",
    agentId: "agent-moss",
    state: "running",
    labels: ["billing"],
    createdAt: "2026-11-13T08:00:00Z",
    updatedAt: "2026-11-13T08:11:00Z",
  }),
];

const line = (id: string, at: string, text: string) => ({ id, at, kind: "log" as const, text });

export const helperTaskDetails: ReadonlyArray<TaskDetail> = [
  {
    taskId: "task-1",
    report: null,
    events: [
      line("e1", "2026-11-13T07:12:00Z", "Read the notes folder: 3 items found"),
      line("e2", "2026-11-13T07:40:00Z", "Wrote the first draft, 640 words"),
      line("e3", "2026-11-13T08:08:00Z", "Cutting to 500 words"),
    ],
    checkpoints: [
      {
        id: "c1",
        path: "~/Cedar studio/drafts/november.md",
        at: "2026-11-13T07:40:00Z",
        undone: false,
      },
      {
        id: "c2",
        path: "~/Cedar studio/drafts/november.md",
        at: "2026-11-13T08:08:00Z",
        undone: false,
      },
    ],
  },
  {
    taskId: "task-2",
    report:
      "I could not finish. Two links are fixed, the third still returns 404 because the page moved to a path that needs a server rule I may not edit.",
    events: [
      line("f1", "2026-11-12T15:05:00Z", "Reproduced: /about-us, /press, /shop/gifts return 404"),
      line("f2", "2026-11-12T15:40:00Z", "Edited links.json: 2 links fixed"),
      line("f3", "2026-11-13T06:30:00Z", "Attempt 2: redirect for /shop/gifts"),
      line(
        "f4",
        "2026-11-13T06:55:00Z",
        "Error: no write access to ~/Developer/cedar-site/server.conf",
      ),
      line("f5", "2026-11-13T06:55:00Z", "Stopped after two failed attempts"),
    ],
    checkpoints: [
      {
        id: "c3",
        path: "~/Developer/cedar-site/links.json",
        at: "2026-11-12T15:40:00Z",
        undone: false,
      },
      {
        id: "c4",
        path: "~/Developer/cedar-site/footer.html",
        at: "2026-11-12T15:41:00Z",
        undone: false,
      },
    ],
  },
  {
    taskId: "task-5",
    report:
      "Five facts kept: the studio is closed in August; invoices go out on the 25th; Quill prefers short drafts; the lookbook ships in March; the shoot needs a second-floor delivery.",
    events: [line("g1", "2026-11-09T09:18:00Z", "Read 14 chats, kept 5 facts")],
    checkpoints: [],
  },
  {
    taskId: "task-3",
    report: null,
    events: [line("h1", "2026-11-13T08:05:00Z", "Draft ready for 4 clients, waiting for approval")],
    checkpoints: [],
  },
];

const v = (version: number, savedAt: string, text: string): SoulVersion => ({
  version,
  savedAt,
  text,
});

/** Older soul versions and today's usage. The current soul of an agent is in `agents.ts`. */
export const helperAgentExtras: Readonly<
  Record<string, { readonly usage: AgentUsage; readonly history: ReadonlyArray<SoulVersion> }>
> = {
  "agent-sid": {
    usage: { tokensToday: 48_200, tasksDoneToday: 3, openJobs: 3 },
    history: [
      v(1, "2026-09-02T09:00:00Z", "## Personality\nCalm.\n\n## How it works\nReads the Board each morning.\n\n## Rules\nAsk before spending money."),
      v(3, "2026-10-12T09:00:00Z", "## Personality\nCalm and direct.\n\n## How it works\nReads the Board each morning, splits goals into portions.\n\n## Rules\nNever start work that costs money without asking.\n\n## Lessons\nPlans with more than six portions get stuck."),
    ],
  },
  "agent-quill": {
    usage: { tokensToday: 21_900, tasksDoneToday: 1, openJobs: 1 },
    history: [
      v(6, "2026-11-02T10:00:00Z", "## Personality\nWarm, precise.\n\n## How it works\nDrafts in the notes folder.\n\n## Rules\nKeep the author's voice.\n\n## Lessons\nNewsletter drafts over 700 words get skimmed."),
    ],
  },
  "agent-tinker": { usage: { tokensToday: 63_500, tasksDoneToday: 0, openJobs: 1 }, history: [] },
  "agent-kame": { usage: { tokensToday: 0, tasksDoneToday: 0, openJobs: 1 }, history: [] },
  "agent-moss": { usage: { tokensToday: 9_400, tasksDoneToday: 2, openJobs: 2 }, history: [] },
};
