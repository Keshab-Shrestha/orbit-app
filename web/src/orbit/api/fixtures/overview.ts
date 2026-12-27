import type {
  BranchActivity,
  FileNode,
  NeedsYouItem,
  UsageStats,
  GitActivity,
  Project,
  ReplyDraft,
  Workspace,
} from "../types";

const DAYS = [
  ["2026-11-07", 92_000, 61_000, 14],
  ["2026-11-08", 12_500, 4_000, 2],
  ["2026-11-09", 210_300, 150_000, 31],
  ["2026-11-10", 145_800, 98_000, 22],
  ["2026-11-11", 98_100, 60_500, 17],
  ["2026-11-12", 171_000, 120_000, 26],
  ["2026-11-13", 184_200, 139_000, 24],
] as const;

/** Simulated split of one day: 90% of the tokens are input (cache reads are inside it), the rest is output. Fresh input is input minus cache reads. */
export function simulatedSplit(tokens: number, cacheRead: number) {
  const input = Math.round(tokens * 0.9);
  return { input, output: tokens - input, fresh: Math.max(input - cacheRead, 0), cached: cacheRead };
}

const needsYou: ReadonlyArray<NeedsYouItem> = [
  {
    id: "ny-1",
    kind: "approval",
    title: "Send the November newsletter",
    detail: "Moss wants to send it to 412 readers.",
    ageLabel: "12 min",
  },
  {
    id: "ny-3",
    kind: "failed",
    title: "Tile prices watch failed",
    detail: "The supplier page returned an error twice, so the check could not finish.",
    ageLabel: "3 h",
  },
  {
    id: "ny-4",
    kind: "reply",
    title: "Reply to Mira about Friday",
    detail: "A draft is ready to review.",
    ageLabel: "yesterday",
  },
];

const branches: ReadonlyArray<BranchActivity> = [
  {
    id: "br-1",
    project: "cedar-site",
    branch: "orbit/task-12",
    agent: "Tinker",
    pushed: false,
    lastCommit: "Fix footer redirects",
  },
  {
    id: "br-2",
    project: "newsletter",
    branch: "draft/november",
    agent: "Moss",
    pushed: true,
    lastCommit: "Tighten the intro",
  },
  {
    id: "br-3",
    project: "studio-floor-renovation-2027-with-a-very-long-project-name",
    branch: "feature/second-floor-delivery-and-cut-plan",
    agent: "Kame",
    pushed: false,
    lastCommit: "Add the cut plan for the second floor delivery and the stair landing",
  },
];

/** Simulated numbers for the mock only. The live service counts real turns (ADR-030), so the mock sets `preview`. */
const fixtureDays = DAYS.map(([day, tokens, cacheRead, runs]) => {
  const { output, fresh, cached } = simulatedSplit(tokens, cacheRead);
  return { day, freshInputTokens: fresh, cachedInputTokens: cached, outputTokens: output, runs };
});
const weekSum = (key: "freshInputTokens" | "cachedInputTokens" | "outputTokens") => fixtureDays.reduce((sum, d) => sum + d[key], 0);
const lastDay = fixtureDays[fixtureDays.length - 1]!;
export const usageFixture: UsageStats = {
  newTokensToday: lastDay.freshInputTokens + lastDay.outputTokens,
  cachedTokensToday: lastDay.cachedInputTokens,
  newTokensWeek: weekSum("freshInputTokens") + weekSum("outputTokens"),
  cachedTokensWeek: weekSum("cachedInputTokens"),
  cacheHitRate: 0.68,
  recorded: true,
  preview: true,
  days: fixtureDays,
  tokenMix: [
    { label: "Fresh input", tokens: weekSum("freshInputTokens") },
    { label: "Cached input", tokens: weekSum("cachedInputTokens") },
    { label: "Output", tokens: weekSum("outputTokens") },
  ],
};

/** For the mock only. The live service has no git source yet (M4). */
export const gitFixture: GitActivity = {
  branches,
  commits14: [0, 2, 1, 0, 0, 3, 5, 2, 0, 1, 4, 6, 3, 2],
  lastDay: "2026-11-13",
};

/** Items of the "Needs you" list, for the render tests. The mock derives its own from its rows. */
export const needsYouFixture: ReadonlyArray<NeedsYouItem> = needsYou;

export const extraReplyFixtures: ReadonlyArray<ReplyDraft> = [
  {
    id: "reply-5",
    app: "Telegram",
    sender: "Mira",
    message: "Can you send me the cut plan for the second floor before Friday?",
    text: "",
    state: "failed",
    error: "The model did not answer in time.",
    tone: "friendly",
    createdAt: "2026-11-13T07:20:00Z",
  },
];

/** Extra fields for the seed replies, by id. */
export const replyExtras: Readonly<Record<string, Partial<ReplyDraft>>> = {
  "reply-1": { sender: "Mira", tone: "friendly" },
  "reply-2": { sender: "Dev", tone: "brief" },
  "reply-3": { sender: "#site", tone: "friendly", app: "Chat" },
  "reply-4": { sender: "Accounts", tone: "formal" },
};

/** Extra fields for the seed projects, by id. */
export const projectExtras: Readonly<Record<string, Partial<Project>>> = {
  "proj-1": {
    agent: "Tinker",
    sources: ["~/Developer/cedar-site/docs", "~/Cedar studio/brand"],
    remoteUrl: "https://example.com/cedar/cedar-site.git",
  },
  "proj-2": { agent: "Moss", sources: ["~/Cedar studio/photos"], remoteUrl: null },
  "proj-3": { agent: "Moss", sources: [], remoteUrl: null },
  "proj-4": { agent: null, sources: [], remoteUrl: null },
};

export const extraProjectFixtures: ReadonlyArray<Project> = [
  {
    id: "proj-5",
    name: "old-landing",
    path: "~/Developer/old-landing",
    branch: "main",
    threadCount: 6,
    model: null,
    lastOpenedAt: "2026-09-02T10:00:00Z",
    archived: true,
    agent: "Tinker",
    sources: [],
    remoteUrl: null,
  },
];

const tree: ReadonlyArray<FileNode> = [
  {
    name: "src",
    path: "src",
    kind: "dir",
    children: [
      {
        name: "components",
        path: "src/components",
        kind: "dir",
        children: [
          {
            name: "Footer.tsx",
            path: "src/components/Footer.tsx",
            kind: "file",
            preview: 'export function Footer() {\n  return <footer>Cedar studio</footer>;\n}\n',
          },
          { name: "Header.tsx", path: "src/components/Header.tsx", kind: "file", preview: "// header\n" },
          { name: "Nav.tsx", path: "src/components/Nav.tsx", kind: "file", preview: "// nav\n" },
        ],
      },
      {
        name: "pages",
        path: "src/pages",
        kind: "dir",
        children: [
          { name: "index.tsx", path: "src/pages/index.tsx", kind: "file", preview: "// home\n" },
          { name: "about.tsx", path: "src/pages/about.tsx", kind: "file", preview: "// about\n" },
        ],
      },
      { name: "redirects.ts", path: "src/redirects.ts", kind: "file", preview: "export const redirects = [];\n" },
    ],
  },
  {
    name: "docs",
    path: "docs",
    kind: "dir",
    children: [
      { name: "README.md", path: "docs/README.md", kind: "file", preview: "# Cedar site\n\nStatic site for the studio.\n" },
    ],
  },
  { name: "package.json", path: "package.json", kind: "file", preview: '{\n  "name": "cedar-site"\n}\n' },
  { name: ".gitignore", path: ".gitignore", kind: "file", preview: "node_modules\ndist\n" },
];

export function workspaceFixture(projectId: string, branch: string | null): Workspace {
  return {
    projectId,
    tree,
    branch: branch ?? "main",
    ahead: 2,
    changes: [
      {
        path: "src/components/Footer.tsx",
        status: "modified",
        additions: 4,
        deletions: 2,
        hunks: [
          {
            id: "h1",
            header: "@@ -1,6 +1,8 @@ export function Footer()",
            lines: [
              { kind: "ctx", text: 'import { Link } from "./Link";', oldNo: 1, newNo: 1 },
              { kind: "ctx", text: "", oldNo: 2, newNo: 2 },
              { kind: "del", text: "export function Footer() {", oldNo: 3, newNo: null },
              { kind: "add", text: "export function Footer({ year }: { year: number }) {", oldNo: null, newNo: 3 },
              { kind: "ctx", text: "  return (", oldNo: 4, newNo: 4 },
              { kind: "del", text: '    <footer><a href="/contact">Contact</a></footer>', oldNo: 5, newNo: null },
              { kind: "add", text: "    <footer>", oldNo: null, newNo: 5 },
              { kind: "add", text: '      <Link to="/contact">Contact</Link>', oldNo: null, newNo: 6 },
              { kind: "add", text: "      <small>{year} Cedar studio</small>", oldNo: null, newNo: 7 },
              { kind: "ctx", text: "  );", oldNo: 6, newNo: 8 },
            ],
          },
          {
            id: "h2",
            header: "@@ -20,3 +22,3 @@ export default Footer",
            lines: [
              { kind: "ctx", text: "", oldNo: 20, newNo: 22 },
              { kind: "ctx", text: "export default Footer;", oldNo: 21, newNo: 23 },
              { kind: "ctx", text: "", oldNo: 22, newNo: 24 },
            ],
          },
        ],
      },
      {
        path: "src/redirects.ts",
        status: "added",
        additions: 3,
        deletions: 0,
        hunks: [
          {
            id: "h3",
            header: "@@ -0,0 +1,3 @@",
            lines: [
              { kind: "add", text: "export const redirects = [", oldNo: null, newNo: 1 },
              { kind: "add", text: '  { from: "/contact-us", to: "/contact" },', oldNo: null, newNo: 2 },
              { kind: "add", text: "];", oldNo: null, newNo: 3 },
            ],
          },
        ],
      },
    ],
    log: [
      { hash: "a1f3c9e", subject: "Fix footer redirects", author: "Tinker", at: "2026-11-13T06:10:00Z" },
      { hash: "7be02d4", subject: "Add contact page", author: "Alex", at: "2026-11-12T15:40:00Z" },
      { hash: "3c9d7aa", subject: "Update the opening hours", author: "Moss", at: "2026-11-11T09:05:00Z" },
      { hash: "0e51b88", subject: "Move the logo to the header", author: "Alex", at: "2026-11-09T11:20:00Z" },
    ],
  };
}
