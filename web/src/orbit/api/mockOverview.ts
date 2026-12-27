import type { MockBus } from "./mockBus";
import type { MockCollection } from "./mockCollection";
import {
  extraProjectFixtures,
  extraReplyFixtures,
  projectExtras,
  replyExtras,
  workspaceFixture,
} from "./fixtures/overview";
import { projectFixtures, replyFixtures } from "./fixtures";
import type {
  Id,
  Project,
  ReplyDraft,
  ReplyTone,
  Workspace,
} from "./types";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

/** Seed rows with the extra fields filled in. */
export const seedProjects = (): ReadonlyArray<Project> => [
  ...projectFixtures.map((project) => ({ ...project, ...projectExtras[project.id] })),
  ...extraProjectFixtures,
];
export const seedReplies = (): ReadonlyArray<ReplyDraft> => [
  ...replyFixtures.map((reply) => ({ ...reply, ...replyExtras[reply.id] })),
  ...extraReplyFixtures,
];

/** The text of a mock draft. A real model replaces this later. */
export function toneText(tone: ReplyTone, sender: string | undefined): string {
  const name = sender ?? "there";
  switch (tone) {
    case "friendly":
      return `Thanks for the note, ${name}. I will look at it today and reply by the end of the day.`;
    case "formal":
      return `Dear ${name}, thank you for your message. I will review it and respond by the end of today.`;
    case "brief":
      return "Got it. Back to you today.";
    case "firm":
      return `${name}, I need until the end of today. I will not reply before then.`;
  }
}

export interface OverviewMockDeps {
  readonly bus: MockBus;
  readonly now: () => Date;
  readonly replies: MockCollection<ReplyDraft>;
  readonly projects: MockCollection<Project>;
  readonly draftDelayMs: number;
}

/** The mock calls that the Replies and Workspace pages add. The dashboard has its own file (`mockDashboard.ts`). */
export function createOverviewMock(deps: OverviewMockDeps) {
  const { bus, now, replies } = deps;
  const iso = () => now().toISOString();
  let workspaces: Readonly<Record<Id, Workspace>> = {};
  let commitCount = 0;

  const finishDraft = (id: Id, tone: ReplyTone) => {
    setTimeout(() => {
      const current = replies.rows().find((row) => row.id === id);
      if (current?.state !== "drafting") return;
      replies.replace(id, (row) => ({
        ...row,
        state: "ready",
        text: toneText(tone, row.sender),
        error: undefined,
      }));
    }, deps.draftDelayMs);
  };

  const workspaceOf = (projectId: Id): Workspace => {
    const found = workspaces[projectId];
    if (found) return found;
    const project = deps.projects.rows().find((row) => row.id === projectId);
    if (!project) throw new Error(`Orbit: no project with id "${projectId}".`);
    const created = workspaceFixture(projectId, project.branch);
    workspaces = { ...workspaces, [projectId]: created };
    return created;
  };

  return {
    replies: {
      async draft(input: { app: string; message: string; tone?: ReplyTone }): Promise<ReplyDraft> {
        const tone = input.tone ?? "friendly";
        // ponytail: the text "[fail]" makes a draft fail, so tests and screenshots can reach that state.
        const failing = input.message.includes("[fail]");
        const created = replies.add({
          id: replies.newId(),
          app: input.app,
          message: input.message,
          text: "",
          tone,
          state: failing ? "failed" : "drafting",
          error: failing ? "The model did not answer in time." : undefined,
          createdAt: iso(),
        });
        if (!failing) finishDraft(created.id, tone);
        return created;
      },
      async edit(id: Id, text: string): Promise<ReplyDraft> {
        return replies.replace(id, (row) => ({ ...row, text }));
      },
      async regenerate(id: Id, tone: ReplyTone): Promise<ReplyDraft> {
        const updated = replies.replace(id, (row) => ({
          ...row,
          tone,
          text: "",
          state: "drafting",
          error: undefined,
        }));
        finishDraft(id, tone);
        return updated;
      },
    },
    workspace: {
      async get(projectId: Id): Promise<Workspace> {
        return workspaceOf(projectId);
      },
      async commit(projectId: Id, message: string): Promise<Workspace> {
        const text = message.trim();
        if (text === "") throw new Error("Orbit: write a commit message first.");
        const current = workspaceOf(projectId);
        if (current.changes.length === 0) throw new Error("Orbit: there is nothing to commit.");
        const next: Workspace = {
          ...current,
          changes: [],
          ahead: current.ahead + 1,
          log: [
            { hash: `c0de${(++commitCount).toString(16).padStart(3, "0")}`, subject: text, author: "Alex", at: iso() },
            ...current.log,
          ],
        };
        workspaces = { ...workspaces, [projectId]: next };
        bus.emit({ area: "projects", type: "updated", id: projectId });
        return next;
      },
    },
  };
}
