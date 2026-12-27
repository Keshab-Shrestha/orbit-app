import type { Routine, Workflow, WorkflowRunRecord } from "../types";

// Fictional automations of the Cedar studio. Node spacing is 296 px (240 wide + 56 gap).
export const workflowFixtures: ReadonlyArray<Workflow> = [
  {
    id: "wf-1",
    name: "Monday studio brief",
    enabled: true,
    trigger: { kind: "schedule", every: "Mondays at 8:00" },
    steps: [
      { id: "s1", agentId: "agent-kame", prompt: "Find three industry items from the last week." },
      { id: "s2", agentId: "agent-quill", prompt: "Write a 150 word brief from Kame's items." },
      { id: "s3", agentId: "agent-sid", prompt: "Add the brief to the Board as a card for review." },
    ],
    layout: {
      trigger: { x: 0, y: 0 },
      s1: { x: 296, y: 32 },
      s2: { x: 592, y: 0 },
      s3: { x: 888, y: 32 },
    },
    lastRunAt: "2026-11-09T08:00:00Z",
  },
  {
    id: "wf-2",
    name: "Invoice reminder",
    enabled: false,
    trigger: { kind: "manual" },
    steps: [
      {
        id: "s1",
        agentId: "agent-moss",
        prompt: "List invoices older than 30 days and draft a reminder for each.",
      },
    ],
    layout: { trigger: { x: 0, y: 0 }, s1: { x: 296, y: 32 } },
    lastRunAt: null,
  },
  {
    id: "wf-3",
    name: "New site issue",
    enabled: true,
    trigger: { kind: "event", name: "site.issue.opened" },
    steps: [
      {
        id: "s1",
        agentId: "agent-quill",
        prompt: "Reproduce the issue and write the failing check first.",
      },
    ],
    layout: { trigger: { x: 0, y: 0 }, s1: { x: 296, y: 32 } },
    lastRunAt: "2026-11-12T15:02:00Z",
  },
  {
    id: "wf-4",
    name: "Weekly memory tidy",
    enabled: true,
    trigger: { kind: "schedule", every: "Fridays at 17:30" },
    steps: [
      {
        id: "s1",
        agentId: "agent-sid",
        prompt: "Merge duplicate facts and list the ones that look stale.",
      },
    ],
    // No saved positions for the step: the canvas lays it out.
    layout: { trigger: { x: 0, y: 0 } },
    lastRunAt: "2026-11-06T17:30:00Z",
  },
  {
    id: "wf-5",
    name: "Client launch pack for the Cedar Street shop opening",
    enabled: true,
    trigger: { kind: "schedule", every: "Every day at 8:00" },
    steps: [
      {
        id: "s1",
        agentId: "agent-kame",
        prompt:
          "Read the project folder for the Cedar Street opening. List every open question from the last five client mails, group them by owner, and mark the ones that block the print order.",
      },
      {
        id: "s2",
        agentId: "agent-quill",
        prompt:
          "Draft a one page status note for the client in plain words. Start with what is done, then what is late and why, then what we need from them by Friday. Keep the tone calm and do not promise dates that the plan does not show.",
      },
      {
        id: "s3",
        agentId: "agent-moss",
        prompt:
          "Check the draft against the contract terms and the last invoice. Flag any line that changes scope or price, and write a short note for the owner on each flag.",
      },
      {
        id: "s4",
        agentId: "agent-sid",
        prompt:
          "Put the note and the flags on the Board as one card for review. Do not send anything to the client. Wait for the owner to approve the card.",
      },
    ],
    layout: {
      trigger: { x: 0, y: 0 },
      s1: { x: 296, y: 32 },
      s2: { x: 592, y: 0 },
      s3: { x: 888, y: 32 },
      s4: { x: 1184, y: 0 },
    },
    lastRunAt: "2026-11-13T08:00:00Z",
  },
  {
    id: "wf-6",
    name: "Supplier price check",
    enabled: true,
    trigger: { kind: "schedule", every: "Every 3 days at 10:00" },
    steps: [
      {
        id: "s1",
        agentId: "agent-tinker",
        prompt: "Open the three supplier pages and copy the tile prices into one table.",
      },
      {
        id: "s2",
        agentId: "agent-quill",
        prompt: "Tell me in two lines which price changed since the last table.",
      },
    ],
    layout: { trigger: { x: 0, y: 0 }, s1: { x: 296, y: 32 }, s2: { x: 592, y: 0 } },
    lastRunAt: "2026-11-12T10:00:00Z",
  },
];

/** Past runs, newest first per workflow. wf-6 failed on its last run. */
export const workflowRunFixtures: ReadonlyArray<WorkflowRunRecord> = [
  { id: "run-1", workflowId: "wf-1", startedAt: "2026-11-09T08:00:00Z", durationMs: 41_000, result: "ok" },
  { id: "run-2", workflowId: "wf-1", startedAt: "2026-11-02T08:00:00Z", durationMs: 38_500, result: "ok" },
  { id: "run-3", workflowId: "wf-1", startedAt: "2026-10-26T08:00:00Z", durationMs: 44_200, result: "ok" },
  { id: "run-4", workflowId: "wf-3", startedAt: "2026-11-12T15:02:00Z", durationMs: 9_800, result: "ok" },
  { id: "run-5", workflowId: "wf-4", startedAt: "2026-11-06T17:30:00Z", durationMs: 6_100, result: "ok" },
  { id: "run-6", workflowId: "wf-5", startedAt: "2026-11-13T08:00:00Z", durationMs: 132_000, result: "ok" },
  { id: "run-7", workflowId: "wf-5", startedAt: "2026-11-12T08:00:00Z", durationMs: 118_000, result: "ok" },
  { id: "run-8", workflowId: "wf-5", startedAt: "2026-11-11T08:00:00Z", durationMs: 125_300, result: "failed" },
  { id: "run-9", workflowId: "wf-5", startedAt: "2026-11-10T08:00:00Z", durationMs: 121_000, result: "ok" },
  { id: "run-10", workflowId: "wf-5", startedAt: "2026-11-09T08:00:00Z", durationMs: 119_400, result: "ok" },
  { id: "run-11", workflowId: "wf-5", startedAt: "2026-11-08T08:00:00Z", durationMs: 117_000, result: "ok" },
  { id: "run-12", workflowId: "wf-6", startedAt: "2026-11-12T10:00:00Z", durationMs: 15_000, result: "failed" },
  { id: "run-13", workflowId: "wf-6", startedAt: "2026-11-09T10:00:00Z", durationMs: 22_400, result: "ok" },
];

export const routineFixtures: ReadonlyArray<Routine> = [
  {
    id: "routine-1",
    name: "Morning inbox sweep",
    schedule: "Every weekday at 08:30",
    agentId: "agent-moss",
    prompt: "Read new mail. List what needs a reply today. Do not send anything.",
    paused: false,
    lastRunAt: "2026-11-13T08:30:00Z",
    lastResult: "ok",
    nextRunAt: "2026-11-14T08:30:00Z",
  },
  {
    id: "routine-2",
    name: "Nightly site check",
    schedule: "Every day at 23:00",
    agentId: "agent-tinker",
    prompt: "Run the link check on the Cedar site and report broken links.",
    paused: false,
    lastRunAt: "2026-11-12T23:00:00Z",
    lastResult: "failed",
    nextRunAt: "2026-11-13T23:00:00Z",
  },
  {
    id: "routine-3",
    name: "Tile prices watch",
    schedule: "Every 3 days at 10:00",
    agentId: "agent-kame",
    prompt: "Check the three supplier pages and tell me once when a price changes.",
    paused: true,
    lastRunAt: "2026-11-08T10:00:00Z",
    lastResult: "skipped",
    nextRunAt: null,
  },
  {
    id: "routine-4",
    name: "Friday wrap-up",
    schedule: "Fridays at 17:00",
    agentId: null,
    prompt: "Write five lines on what got done this week and what is stuck.",
    paused: false,
    lastRunAt: null,
    lastResult: null,
    nextRunAt: "2026-11-13T17:00:00Z",
  },
];
