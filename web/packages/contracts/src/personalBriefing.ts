export type BriefingTopic =
  | "Plan"
  | "Deadline"
  | "Follow-up"
  | "Automation"
  | "Storage"
  | "Resources"
  | "Learning"
  | "Related work"
  | "Routine";
export type BriefingSource =
  | { kind: "task" | "workflow" | "thread" | "operation"; id: string }
  | { kind: "learning" | "schedules" | "resources" };
export type WatchMode = "off" | "observe" | "suggest" | "draft";
export type PersonalWatch = {
  project: string;
  revision: number;
  mode: WatchMode;
  available: boolean;
  expires: number;
  approved: number;
  goal?: { title: string; due: string; total: number; done: number; next: string };
  open: number;
  queued: number;
  suppressed: number;
  resolved: number;
  useful: number;
  dismissed: number;
  resolutionMinutes: number | null;
  history: { at: number; event: string; key: string }[];
};
export type WatchReport = {
  scopes: PersonalWatch[];
  summary: string;
  hints: PersonalHint[];
  replaced: string[];
};
export type PersonalHint = {
  watch?: { revision: number; draft: boolean; useful: boolean; queued: boolean };
  id: string;
  project: string | null;
  topic: BriefingTopic;
  title: string;
  why: string;
  source: BriefingSource;
  weight: number;
  planKey?: string;
  minutes?: number;
  updated?: number;
  decision?: boolean;
  progress?: { done: number; total: number; verified?: number };
  stage?: "Now" | "Next" | "Watching" | "Opportunity";
  steps?: readonly string[];
  relatedThreads?: readonly string[];
  tasks?: readonly string[];
};
export type PersonalBriefing = {
  intelligence?: string;
  asOf: number;
  items: PersonalHint[];
  capacity?: number;
  completed?: number;
  settled?: Record<string, number>;
  verified?: number;
};
