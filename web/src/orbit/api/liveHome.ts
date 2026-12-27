// The live Home dashboard, reply drafts, local backup and workspace over `/orbit/api` (ADR-028).
// Counts, "needs you", the brief and the notices come from the Rust store. What Orbit cannot know yet is said, not
// invented: usage is `null` when the observer does not run (ADR-030), git activity and model drafting are not available, and the local backup and the workspace
// are "not connected yet". No call in this file pretends that something worked.

import type { LiveHttp } from "./liveHttp";
import { OrbitApiError } from "./liveHttp";
import type { ServiceStatus } from "./knowledgeTypes";
import type { OrbitApi } from "./orbitApi";
import type {
  Brief,
  DashboardStats,
  DashboardStatus,
  GitActivity,
  Id,
  IsoTime,
  NeedsYouItem,
  Notice,
  RepliesStatus,
  ReplyDraft,
  ReplyDraftState,
  UsageRange,
  UsageStatus,
  UsageSummary,
  Workspace,
} from "./types";

const seg = (id: Id) => encodeURIComponent(id);

const notAvailable = (what: string): never => {
  throw new OrbitApiError(501, "not_available", `${what} is not connected yet in this build.`);
};

/**
 * The owner's offset from UTC in minutes (Japan is 540). The Rust core has no time zone data, so it buckets days with
 * this number. `Date` gives the offset in the other sign.
 */
export const windowTzOffsetMin = (): number => -new Date().getTimezoneOffset() || 0;

export function liveDashboard(http: LiveHttp, tzOffsetMin: () => number = windowTzOffsetMin): OrbitApi["dashboard"] {
  const items = async <T>(path: string) => (await http.request<{ items: T[] }>("GET", path)).items;
  return {
    status: () => http.request<DashboardStatus>("GET", "/dashboard/status"),
    stats: () => http.request<DashboardStats>("GET", `/dashboard/stats?tz_offset_min=${tzOffsetMin()}`),
    usageStatus: () => http.request<UsageStatus>("GET", "/usage/status"),
    usageSummary: (range: UsageRange) => http.request<UsageSummary>("GET", `/usage/summary?range=${range}&tz_offset_min=${tzOffsetMin()}`),
    // Plans are removed. A service that still sends a `plan` item or a `plans-waiting` notice is ignored.
    needsYou: async () => (await items<NeedsYouItem>("/dashboard/needs-you")).filter((item) => (item.kind as string) !== "plan"),
    brief: () => http.request<Brief>("GET", "/dashboard/brief"),
    // The store has no runner and says so with the notice `runner-off`. The window has one (ADR-080), so the notice is left out.
    notices: async () => (await items<Notice>("/dashboard/notices")).filter((notice) => notice.id !== "runner-off" && !notice.id.startsWith("plans-waiting")),
    dismissNotice: async (id) => {
      await http.request<undefined>("POST", `/dashboard/notices/${seg(id)}/dismiss`);
    },
    // Branches and commits per day from the project folders (ADR-088). The service answers 501 when no git program runs.
    git: () => http.request<GitActivity>("GET", `/dashboard/git?tz_offset_min=${tzOffsetMin()}`),
  };
}

/** The wire form of a draft. `state` uses the store words. The page uses `ready` and `cancelled` (the mock's words). */
interface WireReply {
  readonly id: Id;
  readonly channel: string;
  readonly from: string | null;
  readonly message: string;
  readonly text: string;
  readonly state: "proposed" | "inserted" | "dismissed";
  readonly createdAt: IsoTime;
}

const STATE: Record<WireReply["state"], ReplyDraftState> = { proposed: "ready", inserted: "inserted", dismissed: "cancelled" };

const toDraft = (wire: WireReply): ReplyDraft => ({
  id: wire.id,
  app: wire.channel,
  message: wire.message,
  text: wire.text,
  state: STATE[wire.state],
  createdAt: wire.createdAt,
  ...(wire.from === null ? {} : { sender: wire.from }),
});

export function liveReplies(http: LiveHttp): OrbitApi["replies"] {
  return {
    status: () => http.request<RepliesStatus>("GET", "/replies/status"),
    list: async () => (await http.request<{ items: WireReply[] }>("GET", "/replies")).items.map(toDraft),
    // A model writes drafts, and no model gateway exists yet. `status().drafting` is false, so the page hides these.
    draft: async () => notAvailable("Drafting a reply"),
    regenerate: async () => notAvailable("Drafting a reply"),
    edit: async (id, text) => toDraft(await http.request<WireReply>("PATCH", `/replies/${seg(id)}`, { text })),
    // Marks the draft inserted and answers with its text. The service sends nothing (ADR-028).
    insert: async (id) => toDraft(await http.request<WireReply>("POST", `/replies/${seg(id)}/insert`)),
    dismiss: async (id) => toDraft(await http.request<WireReply>("POST", `/replies/${seg(id)}/dismiss`)),
    clear: async (scope) => {
      await http.request<undefined>("POST", "/replies/clear", { scope });
    },
  };
}

export function liveLocalBackup(http: LiveHttp): OrbitApi["localBackup"] {
  const gone = async (): Promise<never> => notAvailable("The local text backup");
  return { status: () => http.request<ServiceStatus>("GET", "/local-backup/status"), get: gone, save: gone, check: gone, send: gone, clear: gone };
}

/** Files, changes and git of a project, read from its folder (ADR-089). Nothing is written: a commit is not available. */
export function liveWorkspace(http: LiveHttp): OrbitApi["workspace"] {
  return {
    status: () => http.request<ServiceStatus>("GET", "/workspace/status"),
    get: (projectId) => http.request<Workspace>("GET", `/workspace/${seg(projectId)}`),
    commit: async () => notAvailable("Committing from the workspace"),
  };
}
