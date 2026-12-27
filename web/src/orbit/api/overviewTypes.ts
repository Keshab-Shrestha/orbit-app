// Types for the Dashboard, Reply drafts, Local backup, Projects and Workspace pages.
import type { Id, IsoTime } from "./types";

// ---- Dashboard ----
export interface DayStat {
  /** Calendar day, YYYY-MM-DD. */
  readonly day: string;
  /** Input that was not read from cache (`input - cache read`, at least 0). */
  readonly freshInputTokens: number;
  /** Input read from cache. */
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
  /** Provider turns that ended on this day. */
  readonly runs: number;
}
export interface NeedsYouItem {
  readonly id: Id;
  readonly kind: "approval" | "failed" | "reply";
  readonly title: string;
  readonly detail: string;
  readonly ageLabel: string;
}
export interface BranchActivity {
  readonly id: Id;
  readonly project: string;
  readonly branch: string;
  readonly agent: string;
  readonly pushed: boolean;
  readonly lastCommit: string;
}
export interface TokenMixPart {
  readonly label: string;
  readonly tokens: number;
}
/**
 * Token use, counted by the proxy from the turns it saw end on the sidecar WebSocket (M2, ADR-030). Tokens only: Orbit
 * has no price table, so no cost is shown. The live service says `usage: null` only when the observer does not run, and
 * the page then says "Usage: not connected yet". The mock has simulated numbers and sets `preview`. Nothing is counted
 * twice (ADR-032): "new" tokens are fresh input plus output, "cached" tokens are cache reads, and they do not overlap.
 */
export interface UsageStats {
  /** In the owner's calendar day (the live client sends the UTC offset of the window). */
  readonly newTokensToday: number;
  readonly cachedTokensToday: number;
  readonly newTokensWeek: number;
  readonly cachedTokensWeek: number;
  /** Share of input served from cache this week, 0 to 1. `null` when no input was counted. */
  readonly cacheHitRate: number | null;
  /** Seven days, oldest first, one entry for each day (a day with no use has zeros). */
  readonly days: ReadonlyArray<DayStat>;
  readonly tokenMix: ReadonlyArray<TokenMixPart>;
  /** False until the first turn is kept: the page then says "No usage recorded yet". */
  readonly recorded: boolean;
  /** True when the numbers are simulated (the mock). The page labels them. Always false in the live service. */
  readonly preview: boolean;
}

export type UsageRange = "today" | "7d" | "30d";
/**
 * Sums of the rows of a range. `inputTokens` already holds the cache numbers. So `freshInputTokens` is `input - cache read`
 * of each row (at least 0; cache writes stay inside it), and `totalTokens` is fresh + cached (`cacheReadTokens`) + output
 * (ADR-032).
 */
export interface UsageTotals {
  readonly events: number;
  /** Turns that did not end well (failed, cancelled or interrupted). */
  readonly failed: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly freshInputTokens: number;
  readonly totalTokens: number;
}
export interface UsageByProvider extends UsageTotals {
  readonly provider: string;
}
export interface UsageByModel extends UsageTotals {
  readonly provider: string;
  readonly model: string;
}
export interface UsageBucket extends UsageTotals {
  /** The owner's calendar day, YYYY-MM-DD. */
  readonly day: string;
}
export interface UsageSummary {
  readonly range: UsageRange;
  readonly tzOffsetMin: number;
  readonly from: string;
  readonly to: string;
  readonly totals: UsageTotals;
  /** Biggest first. */
  readonly byProvider: ReadonlyArray<UsageByProvider>;
  readonly byModel: ReadonlyArray<UsageByModel>;
  /** One bucket for each day of the range, oldest first. */
  readonly days: ReadonlyArray<UsageBucket>;
  readonly retentionDays: number;
}
/** The state of the usage observer. */
export interface UsageStatus {
  /** The store is open, so a summary can be read. */
  readonly available: boolean;
  /** The observer runs and counts new turns. */
  readonly observing: boolean;
  /** Frames or facts that were not observed (a queue was full or a frame was too big). */
  readonly droppedFrames: number;
  /** Frames or items that looked like usage and did not parse. */
  readonly parseFailures: number;
  readonly writeFailures: number;
  readonly since: string | null;
}
/** Branches with a commit in the last 14 days and commits per day, read from the project folders (ADR-088). `agent` is the author of the last commit. */
export interface GitActivity {
  readonly branches: ReadonlyArray<BranchActivity>;
  /** Commits per day for 14 days, oldest first. */
  readonly commits14: ReadonlyArray<number>;
  /** Calendar history. Older hosts only return commits14. */
  readonly commits84?: ReadonlyArray<number>;
  /** Up to one year of daily activity, oldest first. */
  readonly commits365?: ReadonlyArray<number>;
  /** The calendar day of the last count, YYYY-MM-DD. */
  readonly lastDay: string;
}
/** Which parts of the Home page have a real source. `false` means the page shows "not connected yet". */
export interface DashboardStatus {
  readonly usage: boolean;
  readonly git: boolean;
}

// ---- Reply drafts ----
export type ReplyTone = "friendly" | "formal" | "brief" | "firm";
/**
 * `channels`: can drafts arrive from a channel? In the live service an agent saves them with the tool `reply_draft` (ADR-102).
 * `drafting`: can a model write or rewrite a draft? Not until the model gateway exists. The page hides "New draft",
 * the tone chips and "Regenerate" when it is false.
 */
export interface RepliesStatus {
  readonly channels: boolean;
  readonly drafting: boolean;
}
/** What `replies.clear` deletes for good: drafts that are `decided` (inserted or dismissed), or `all`. */
export type ReplyClearScope = "decided" | "all";

// ---- Workspace ----
export interface FileNode {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "dir";
  readonly children?: ReadonlyArray<FileNode>;
  /** Short text preview of a file. */
  readonly preview?: string;
}
export interface DiffLine {
  readonly kind: "add" | "del" | "ctx";
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
}
export interface DiffHunk {
  readonly id: Id;
  readonly header: string;
  readonly lines: ReadonlyArray<DiffLine>;
}
export interface FileChange {
  readonly path: string;
  readonly status: "modified" | "added" | "deleted";
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: ReadonlyArray<DiffHunk>;
}
export interface GitCommit {
  readonly parents?: readonly string[];
  readonly refs?: string;
  readonly hash: string;
  readonly subject: string;
  readonly author: string;
  readonly at: IsoTime;
}
export interface Workspace {
  readonly changeCount?: number | null;
  readonly review?: {
    readonly behind:number|null;
    readonly head:string|null;
    readonly conflicts:readonly string[]|null;
    readonly worktrees:readonly {path:string;branch:string|null;locked:boolean}[]|null;
  };
  readonly projectId: Id;
  readonly tree: ReadonlyArray<FileNode>;
  readonly changes: ReadonlyArray<FileChange>;
  readonly branch: string;
  readonly ahead: number;
  readonly log: ReadonlyArray<GitCommit>;
}
