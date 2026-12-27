// Fixtures of the Memory, Brain, Skills hub and Plugins pages. Fictional data: a two-person design studio.
import type { MemoryStatus, MemorySuggestion } from "../knowledgeTypes";
import { edgesOf } from "../mockBrain";
import type { BrainGraph, BrainNode, BrainSource, HubSkill, MemoryFact, Plugin, Skill } from "../types";

type Draft = readonly [id: string, text: string, source: string, createdAt: string];
const fromDrafts = (kind: MemoryFact["kind"], drafts: ReadonlyArray<Draft>): MemoryFact[] =>
  drafts.map(([id, text, source, createdAt]) => ({ id, kind, text, source, createdAt }));

const facts: ReadonlyArray<Draft> = [
  ["mem-1", "Cedar studio ships a newsletter on the first Tuesday of each month.", "you told me", "2026-10-02T09:00:00Z"],
  ["mem-2", "Prefers short answers. Detail only when asked.", "Chat: Planning week 44", "2026-10-28T11:30:00Z"],
  ["mem-3", "The studio floor is 42 square metres. Any tile quote must cover 45 to allow for cuts and breakage, and must include delivery to the second floor.", "Chat: Tile suppliers", "2026-11-05T14:00:00Z"],
  ["mem-4", "Invoices are paid in 30 days. Remind at day 35.", "you told me", "2026-09-14T08:00:00Z"],
  ["mem-7", "Harbor Cafe is the largest client. Their contact is Mina.", "Chat: Client list", "2026-09-20T10:15:00Z"],
  ["mem-8", "Pine Dental wants the site rebuild live before 1 April.", "Chat: Pine Dental kickoff", "2026-10-09T13:40:00Z"],
  ["mem-9", "Never send an email without showing the draft first.", "you told me", "2026-09-01T07:55:00Z"],
  ["mem-10", "Work hours are 9 to 17, Monday to Friday. Do not schedule on Friday after 15.", "Chat: Planning week 41", "2026-10-12T09:20:00Z"],
  ["mem-11", "Photos for the menu redesign are in the Harbor shared folder, not in the studio drive.", "Task: Menu redesign", "2026-10-21T15:05:00Z"],
  ["mem-12", "Uses the metric system and writes dates as day month year.", "you told me", "2026-09-03T08:30:00Z"],
  ["mem-13", "The studio laptop is a Mac mini. It sleeps at night, so routines run at 07:30.", "Chat: Routines", "2026-11-01T18:00:00Z"],
  ["mem-14", "Likes a one-line summary first, then the details.", "Chat: Planning week 44", "2026-10-28T11:34:00Z"],
];
const notes: ReadonlyArray<Draft> = [
  ["mem-15", "Idea: a yearly print of the best newsletter links, one page per month.", "you told me", "2026-11-09T20:10:00Z"],
  ["mem-16", "Check with Mina before using the cafe logo in a case study.", "Chat: Menu redesign", "2026-11-11T12:45:00Z"],
  ["mem-17", "The Daylight palette needs a darker grey for small text. Test on the cafe menu.", "Task: Menu redesign", "2026-11-12T09:05:00Z"],
];
const episodes: ReadonlyArray<Draft> = [
  ["mem-5", "Fixed the footer links by renaming /about-us to /about and adding a redirect.", "Task: Fix footer links", "2026-11-13T06:50:00Z"],
  ["mem-6", "Newsletter draft cut from 900 to 480 words after a skim test.", "Task: November newsletter", "2026-11-12T16:20:00Z"],
  ["mem-18", "Asked for three tile quotes. Supplier A has not answered yet.", "Chat: Tile suppliers", "2026-11-13T05:30:00Z"],
  ["mem-19", "Reordered the board: invoices first, then the cafe menu.", "Chat: Planning week 46", "2026-11-13T01:10:00Z"],
  ["mem-20", "Summarised 14 unread emails. Two need a reply today.", "Routine: Morning brief", "2026-11-13T00:30:00Z"],
  ["mem-21", "Proofread the Pine Dental about page. Marked 4 guesses with [check].", "Task: Proofread about page", "2026-11-12T11:15:00Z"],
  ["mem-22", "Drafted the reply to Mina about the menu photos. Not sent: waiting for approval.", "Chat: Menu redesign", "2026-11-12T08:40:00Z"],
  ["mem-23", "Checked 212 links on the cafe site. 3 return 404. List saved to the board.", "Task: Link check", "2026-11-11T14:25:00Z"],
  ["mem-24", "Moved the newsletter send from Tuesday 08:00 to 09:00 after the open-rate review.", "Chat: Newsletter review", "2026-11-11T10:05:00Z"],
  ["mem-25", "Compared two tile quotes. Supplier B is cheaper but does not deliver upstairs.", "Chat: Tile suppliers", "2026-11-10T16:50:00Z"],
  ["mem-26", "Weekly review: 9 tasks done, 2 held, 1 failed (the crawler could not start).", "Routine: Weekly review", "2026-11-10T07:30:00Z"],
  ["mem-27", "Renamed the Winter campaign folder and updated three links in the notes.", "Task: Tidy notes", "2026-11-09T19:20:00Z"],
  ["mem-28", "Explained the difference between a redirect and a rewrite for the site rebuild.", "Chat: Site rebuild", "2026-11-09T13:00:00Z"],
  ["mem-29", "Built the invoice reminder list. Five invoices pass day 35 this week.", "Routine: Invoice reminders", "2026-11-09T07:30:00Z"],
  ["mem-30", "Sunday: no tasks ran. The laptop was asleep until 10:12.", "Routine: Morning brief", "2026-11-08T01:20:00Z"],
  ["mem-31", "Drafted two subject lines for the November newsletter and kept the shorter one.", "Task: November newsletter", "2026-11-08T09:45:00Z"],
  ["mem-32", "Read the Harbor brand guide. Primary colour is a deep green, never on a photo.", "Task: Menu redesign", "2026-11-07T15:35:00Z"],
  ["mem-33", "Checked the Pine Dental site speed: 2.9 s on mobile. Target is under 2 s.", "Task: Site rebuild", "2026-11-07T11:10:00Z"],
  ["mem-34", "Listed 6 folders under Archive for backup. One was missing and was skipped.", "Chat: Backup", "2026-11-07T08:05:00Z"],
  ["mem-35", "Long session on the studio floor plan: measured three rooms, agreed on 45 square metres of tile, and asked for delivery to the second floor, with a note to compare quotes on the same terms next week.", "Chat: Studio floor", "2026-11-07T04:40:00Z"],
];

export const memoryFixtures: ReadonlyArray<MemoryFact> = [
  ...fromDrafts("fact", facts),
  ...fromDrafts("note", notes),
  ...fromDrafts("episode", episodes),
];

export const suggestionFixtures: ReadonlyArray<MemorySuggestion> = [
  { id: "sug-1", text: "Mina at Harbor Cafe answers email only before noon.", source: "Chat: Menu redesign", createdAt: "2026-11-13T05:40:00Z" },
  { id: "sug-2", text: "Newsletter links should open in the same tab.", source: "Chat: Newsletter review", createdAt: "2026-11-12T10:10:00Z" },
  { id: "sug-3", text: "Pine Dental is closed on Wednesdays, so do not book calls then.", source: "Chat: Pine Dental kickoff", createdAt: "2026-11-11T09:00:00Z" },
];

export const memoryStatusFixture: MemoryStatus = {
  lastIndexedAt: "2026-11-13T08:05:00Z",
  indexing: false,
  keptChats: 3,
};

// ---- Brain: 14 notes, 6 facts, 5 documents ----
type NodeDraft = readonly [id: string, kind: BrainNode["kind"], title: string, body: string, updatedAt: string, doc?: readonly [sourceId: string, path: string]];
const nodeDrafts: ReadonlyArray<NodeDraft> = [
  ["note-1", "note", "Cedar studio", "A two-person design studio. See [[Newsletter]] and [[Studio floor]]. Clients: [[Harbor Cafe]] and [[Pine Dental]].", "2026-11-10T09:00:00Z"],
  ["note-2", "note", "Newsletter", "First Tuesday of the month. Under 500 words. Link the long read. See [[Voice guide]]. Old issues live in [[Brand guide]]. Next theme: [[Winter campaign]].", "2026-11-12T16:25:00Z"],
  ["note-3", "note", "Studio floor", "42 m2. Tile quotes: [[Supplier A]], [[Supplier B]], [[Supplier C]]. Pay by the rules in [[Invoice rules]].", "2026-11-05T14:10:00Z"],
  ["note-4", "note", "Supplier A", "Quote pending.", "2026-11-05T14:12:00Z"],
  ["note-5", "note", "Supplier B", "Cheapest. Delivery not included.", "2026-11-06T10:00:00Z"],
  ["note-6", "note", "Harbor Cafe", "Client since 2024. The menu redesign shipped in October. See [[Menu redesign]] and [[Invoice rules]].", "2026-11-11T12:50:00Z"],
  ["note-7", "note", "Pine Dental", "Client. The site rebuild starts in spring. See [[Site rebuild]].", "2026-10-09T13:45:00Z"],
  ["note-8", "note", "Menu redesign", "Two weeks, print and web. Photos come from [[Harbor Cafe]]. Colours follow the [[Brand guide]].", "2026-11-12T09:10:00Z"],
  ["note-9", "note", "Site rebuild", "A static site. Run the [[Launch checklist]] before it goes live. Owner: [[Cedar studio]].", "2026-11-07T11:20:00Z"],
  ["note-10", "note", "Launch checklist", "Links, alt text, redirects. Build the [[Redirect map]] first.", "2026-11-09T13:10:00Z"],
  ["note-11", "note", "Redirect map", "/about-us to /about. /work to /projects.", "2026-11-13T06:55:00Z"],
  ["note-12", "note", "Invoice rules", "30 days. Remind at day 35. Late fee only after a call.", "2026-09-14T08:05:00Z"],
  ["note-13", "note", "Brand guide", "Harbor: deep green, never on a photo. Cedar: black on white, one accent.", "2026-11-07T15:40:00Z"],
  ["note-14", "note", "Weekly review", "Friday 15:00. Count done, held and failed tasks. Links: [[Cedar studio]].", "2026-11-10T07:35:00Z"],
  ["fact-1", "fact", "Short answers", "Prefers short answers. Detail only when asked.", "2026-10-28T11:30:00Z"],
  ["fact-2", "fact", "Invoice terms", "Invoices are paid in 30 days. See [[Invoice rules]].", "2026-09-14T08:00:00Z"],
  ["fact-3", "fact", "Tile quote rule", "A tile quote must cover 45 m2 and include delivery. See [[Studio floor]].", "2026-11-05T14:00:00Z"],
  ["fact-4", "fact", "Newsletter day", "First Tuesday of each month. See [[Newsletter]].", "2026-10-02T09:00:00Z"],
  ["fact-5", "fact", "Reminder at day 35", "Remind at day 35. See [[Invoice rules]].", "2026-09-14T08:02:00Z"],
  ["fact-6", "fact", "Floor size", "The studio floor is 42 square metres. See [[Studio floor]].", "2026-11-05T14:01:00Z"],
  ["doc-1", "source", "brand-guide.md", "Imported from the notes folder. Feeds [[Brand guide]].", "2026-11-07T15:30:00Z", ["src-1", "brand-guide.md"]],
  ["doc-2", "source", "clients.md", "Imported from the notes folder. Feeds [[Harbor Cafe]] and [[Pine Dental]].", "2026-11-02T10:00:00Z", ["src-1", "clients.md"]],
  ["doc-3", "source", "newsletter-nov.md", "Imported from the drafts folder. Feeds [[Newsletter]].", "2026-11-12T16:00:00Z", ["src-2", "newsletter-nov.md"]],
  ["doc-4", "source", "menu-v3.md", "Imported from the drafts folder. Feeds [[Menu redesign]].", "2026-11-12T09:00:00Z", ["src-2", "menu-v3.md"]],
  ["doc-5", "source", "suppliers.csv", "Imported from the notes folder. Feeds [[Supplier A]] and [[Supplier B]].", "2026-11-06T09:50:00Z", ["src-1", "suppliers.csv"]],
];
const brainNodes: ReadonlyArray<BrainNode> = nodeDrafts.map(([id, kind, title, body, updatedAt, doc]) => ({
  id, kind, title, body, updatedAt,
  ...(doc ? { sourceId: doc[0], path: doc[1] } : {}),
}));
const brainSources: ReadonlyArray<BrainSource> = [
  { id: "src-1", path: "~/Cedar studio/notes", enabled: true, includeDocuments: true, status: "synced", noteCount: 3, lastSyncAt: "2026-11-13T08:00:00Z", skippedCount: 0, errorCode: null },
  { id: "src-2", path: "~/Cedar studio/drafts", enabled: true, includeDocuments: false, status: "failed", noteCount: 2, lastSyncAt: "2026-11-12T16:10:00Z", skippedCount: 1, errorCode: "path_not_accessible" },
  { id: "src-3", path: "~/Archive/2024 clients and old projects/spring and summer proposals", enabled: true, includeDocuments: true, status: "missing", noteCount: 0, lastSyncAt: null, skippedCount: 0, errorCode: null },
];
export const brainFixture: BrainGraph = {
  nodes: brainNodes,
  edges: edgesOf(brainNodes),
  sources: brainSources,
};

// ---- Skills ----
export const skillFixtures: ReadonlyArray<Skill> = [
  { id: "skill-brief", name: "Write a brief", description: "Turn notes into a 150 word brief.", body: "# Write a brief\n\n1. Read the notes.\n2. State the point in one sentence.\n3. Add at most three supporting lines.\n4. End with one question or next step.\n", agentIds: ["agent-sid", "agent-quill"], source: "own", backup: "# Write a brief\n\n1. Read the notes.\n2. State the point.\n3. Add supporting lines.\n", },
  { id: "skill-proof", name: "Proofread", description: "Check spelling, tone and repeated words. Mark guesses with [check].", body: "# Proofread\n\nRead once for meaning. Read again for spelling. Do not rewrite the voice.\n", agentIds: ["agent-quill"], source: "hub", backup: null },
  { id: "skill-triage", name: "Triage inbox", description: "Sort mail into reply today, reply later and ignore.", body: "# Triage inbox\n\nNever send. List only.\n", agentIds: [], source: "own", backup: null },
  { id: "skill-links", name: "Link check", description: "Find broken links on a site and list them with the page that holds each one.", body: "# Link check\n\nCrawl from the home page. Report status codes other than 200.\n", agentIds: ["agent-tinker"], source: "hub", backup: null },
  { id: "skill-digest", name: "Weekly digest", description: "Summarise the week: done, held, failed.", body: "# Weekly digest\n\nCount tasks by state.\nName the one thing that blocked most work.\n", agentIds: ["agent-moss"], source: "own", backup: null },
];

const LONG_PREVIEW = `---
name: Release notes
version: 0.4.2
---

# Release notes

Write release notes from a list of commits.

## Steps

1. Run \`git log --oneline\` from the last tag.
2. Group the commits by **user-visible change**.
3. Drop merge commits and version bumps.
4. Write one line per change, in the past tense.

## Rules

- Never invent a change.
- Link an issue only when the commit names it.
- Keep each line under 90 characters, so the notes fit a terminal and a changelog file without wrapping or losing the meaning of the change that shipped.
`;

export const hubSkillFixtures: ReadonlyArray<HubSkill> = [
  { id: "hub-1", name: "Meeting notes", author: "Ana", description: "Turn a transcript into decisions and owners.", preview: "# Meeting notes\n\nList decisions first, then owners.\n\n- One line per decision.\n- Put a name on every action.", installed: false, updateAvailable: false, pending: true, version: "1.1.0", handEdited: false, flags: [] },
  { id: "hub-2", name: "Proofread", author: "Ravi", description: "Check spelling, tone and repeated words.", preview: "# Proofread\n\nRead once for meaning.", installed: true, updateAvailable: true, pending: false, version: "1.2.0", handEdited: false, flags: [] },
  { id: "hub-3", name: "Release notes", author: "Mika", description: "Write notes from a list of commits.", preview: LONG_PREVIEW, installed: false, updateAvailable: false, pending: false, version: "0.4.2", handEdited: false, flags: [{ kind: "shell", text: "Runs git log in a shell." }] },
  { id: "hub-4", name: "Link check", author: "Lee", description: "Find broken links on a site.", preview: "# Link check\n\nCrawl from the home page.", installed: true, updateAvailable: false, pending: false, version: "0.9.1", handEdited: false, flags: [{ kind: "network", text: "Fetches pages from the sites you name." }] },
  { id: "hub-5", name: "Citation tidy", author: "Noor", description: "Normalise a list of sources into one citation style.", preview: "# Citation tidy\n\nOne style, no exceptions.", installed: false, updateAvailable: false, pending: true, version: "2.0.0", handEdited: false, flags: [{ kind: "writes-files", text: "Writes a .bib file next to your notes." }] },
  { id: "hub-6", name: "Triage inbox", author: "Sam", description: "Sort mail into reply today, later and ignore.", preview: "# Triage inbox\n\nList only. Never send.", installed: false, updateAvailable: false, pending: false, version: "1.0.3", handEdited: false, flags: [{ kind: "name-clash", text: "You already have a skill named Triage inbox." }] },
  { id: "hub-7", name: "Daily standup", author: "Ivo", description: "Write three lines: done, next, blocked.", preview: "# Daily standup\n\nThree lines. No more.", installed: true, updateAvailable: false, pending: false, version: "2.0.0", handEdited: true, flags: [] },
  { id: "hub-8", name: "Invoice reminder", author: "Tess", description: "List invoices past day 35 and draft a polite nudge.", preview: "# Invoice reminder\n\nDraft only. Show before sending.", installed: true, updateAvailable: false, pending: false, version: "1.0.0", handEdited: false, flags: [] },
];

// ---- Plugins ----
export const pluginFixtures: ReadonlyArray<Plugin> = [
  { id: "plug-1", kind: "mcp", name: "calendar", source: "npx cedar-calendar-mcp --read-only", enabled: true, trusted: true, status: "ready", detail: "3 tools found", tools: ["list_events", "find_free_time", "get_event"], agentIds: ["agent-moss", "agent-sid"] },
  { id: "plug-2", kind: "mcp", name: "site-crawler", source: "node ~/tools/crawler/server.js", enabled: true, trusted: false, status: "failed", detail: "Could not start: exit code 1. Is Node 22 on the PATH?", tools: [], agentIds: ["agent-tinker"] },
  { id: "plug-3", kind: "skill-pack", name: "Cedar writing pack", source: "~/Cedar studio/skills", enabled: true, trusted: true, status: "ready", detail: null, tools: [], agentIds: ["agent-quill"] },
  { id: "plug-4", kind: "mcp", name: "price-watch", source: "python3 ~/tools/prices/mcp.py", enabled: false, trusted: true, status: "off", detail: null, tools: [], agentIds: [] },
  { id: "plug-5", kind: "mcp", name: "docs-search", source: "https://mcp.cedar.example/docs", enabled: true, trusted: false, status: "ready", detail: "2 tools found", tools: ["search_docs", "read_page"], agentIds: ["agent-sid"] },
];
