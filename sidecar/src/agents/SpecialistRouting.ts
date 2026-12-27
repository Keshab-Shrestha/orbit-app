// @effect-diagnostics nodeBuiltinImport:off -- Desktop's local, read-only roster is maintained by orbit-store.
import { rankByPerformance } from "./AgentEvaluation.ts";
import type { AgentOutcome } from "@orbit/shared/agentPerformance";
import { constants } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const desktopRouting = process.platform === "darwin" && process.env.ORBIT_MODE === "desktop";

type Profile = {
  id: string;
  name: string;
  model?: string | null;
  busy?: boolean;
  role: string;
  skillIds: string[];
  soul: string;
  descriptions: string;
};

const ignored = new Set(
  "the a an of to from by with into in and for on about this that is are be it my our your you i me do want please could can would should now lets let how what help need make create new add build use using project work task change update improve fix agent team assigned current instructions deliver report".split(
    " ",
  ),
);
const concepts = [
  "frontend react vue css html tailwind javascript typescript webpage website landing",
  "backend api apis endpoint endpoints rest graphql server",
  "database databases sql postgres postgresql sqlite mysql schema migration migrations",
  "debugging debug crash crashes bug bugs error errors broken reproduce",
  "security permissions vulnerability vulnerabilities authentication authorization",
  "native swift swiftui macos iphone ios",
  "ai llm llms retrieval rag embeddings",
  "analytics analyze analyse spreadsheet spreadsheets csv metrics dashboard",
  "product discovery roadmap prioritization",
  "design ux usability wireframe figma mockup",
  "release deployment deploy devops docker kubernetes cicd",
  "schedules schedule automation automations workflow workflows cron webhook webhooks",
  "localization translation translate documentation docs readme writing",
  "video videos storyboard storyboards reels youtube",
  "orchestration routing delegation agents",
  "research sources evidence citations references",
].map((group) => [...words(group)]);

function words(text: string) {
  return new Set(
    (
      text
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? []
    )
      .filter((word) => word.length > 1 && !ignored.has(word))
      .map((word) => (word.length >= 4 && !/(?:ss|is|os|us|js)$/.test(word) ? word.replace(/s$/, "") : word)),
  );
}

// Read the same versioned soul that the agent launcher will use. Never send the roster's
// private markdown or arbitrary skill instructions to the chat provider for classification.
function roster(home: string): Profile[] {
  const db = new DatabaseSync(join(home, "orbit.sqlite"), { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT a.id,a.name,a.status,a.model,a.role,a.department,a.skill_ids,
      (SELECT body FROM agent_souls WHERE agent_id=a.id ORDER BY version DESC LIMIT 1) AS soul
      FROM agents a WHERE a.tier='agent' AND a.status IN ('idle','working')
      AND NOT EXISTS (SELECT 1 FROM agents child WHERE child.reports_to=a.id AND child.status!='paused')
      ORDER BY a.created_at,a.id LIMIT 200`,
      )
      .all();
    return rows.map((row) => {
      const ids: unknown = JSON.parse(String(row.skill_ids));
      return {
        id: String(row.id),
        name: String(row.name),
        busy: row.status === "working",
        model: typeof row.model === "string" ? row.model : null,
        role: String(row.role) + " " + String(row.department ?? ""),
        soul: String(row.soul ?? ""),
        skillIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [],
        descriptions: "",
      };
    });
  } finally {
    db.close();
  }
}

async function skillSummary(root: string, id: string) {
  const match = /^(own|user):([a-z0-9][a-z0-9._-]{0,63})$/i.exec(id);
  if (!match) return "";
  const shared = match[1] === "user";
  if (shared && !process.env.HOME) return "";
  const base = shared ? join(process.env.HOME!, ".claude", "skills") : root;
  const folder = join(base, match[2]!);
  try {
    if (!shared && !(await lstat(base)).isDirectory()) return "";
    if (!(await lstat(folder)).isDirectory()) return "";
    const file = await open(
      join(folder, "SKILL.md"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 65536) return "";
      const buffer = Buffer.alloc(4096);
      await file.read(buffer, 0, buffer.length, 0);
      const text = buffer.toString();
      const metadata = shared ? (text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "") : text;
      return metadata.match(/^description:\s*([^\r\n]{1,500})/m)?.[1] ?? "";
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

export async function routingProfiles(): Promise<Profile[]> {
  const home = process.env.ORBIT_HOME;
  if (!desktopRouting || !home) return [];
  try {
    const profiles = roster(home);
    const root = join(home, "skills");

    const ids = Array.from(new Set(profiles.flatMap((p) => p.skillIds))).slice(0, 512);
    const summaries = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 16) {
      await Promise.all(
        ids.slice(i, i + 16).map(async (id) => summaries.set(id, await skillSummary(root, id))),
      );
    }
    return profiles.map((p) => ({
      ...p,
      descriptions: p.skillIds.map((id) => summaries.get(id)).join(" "),
    }));
  } catch {
    return [];
  }
}

export function rankSpecialists(
  profiles: readonly Profile[],
  text: string,
  outcomes: readonly AgentOutcome[] = [],
  model?: string,
) {
  const request = words(text.slice(0, 12000));
  const related = concepts.filter((group) => group.some((w) => request.has(w)));
  const indexed = profiles.map((profile) => {
    const role = words(profile.role);
    const skills = words(profile.skillIds.join(" "));
    const soul = words(profile.soul);
    const descriptions = words(profile.descriptions);
    return { profile, role, skills, soul, descriptions };
  });
  const frequencies = new Map<string, number>();
  for (const row of indexed) {
    for (const token of new Set([...row.role, ...row.skills, ...row.soul, ...row.descriptions])) {
      frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    }
  }
  const matches = indexed
    .map((row) => {
      let score = 0;
      for (const term of request) {
        const weight = Math.log(1 + indexed.length / (frequencies.get(term) ?? 1));
        score +=
          weight *
          ((row.role.has(term) ? 4 : 0) +
            (row.skills.has(term) ? 3 : 0) +
            (row.soul.has(term) ? 2 : 0) +
            (row.descriptions.has(term) ? 0.8 : 0));
      }
      for (const group of related) {
        const overlap = group.filter((w) => row.role.has(w) || row.skills.has(w)).length;
        if (overlap) score += 3 + Math.min(overlap, 4);
      }
      // Large general-purpose skill bundles otherwise swamp focused profiles.
      score /= Math.sqrt(Math.max(1, row.profile.skillIds.length / 3));
      return {
        id: row.profile.id,
        name: row.profile.name,
        busy: !!row.profile.busy,
        model: row.profile.model ?? null,
        score,
      };
    })
    .filter((row) => row.score >= 4)
    .sort((a, b) => b.score - a.score);
  return rankByPerformance(matches, outcomes, text, model);
}

export async function specialistNote(text: string, outcomes: readonly AgentOutcome[] = [], model?: string) {
  if (!desktopRouting || !text.trim() || text.trimStart().startsWith("/")) return "";
  if (/^(hi|hello|thanks|thank you|ok|okay|yes|no|continue|go on|please continue)[.! ]*$/i.test(text.trim()))
    return "";
  const profiles = await routingProfiles();
  if (!profiles.length) return "";
  const lower = text.toLowerCase();
  const mentioned = profiles.filter((p) => lower.includes("@" + p.name.toLowerCase()));
  if (mentioned.length || /@[^\n]{1,80}\s+\[[a-f0-9-]{36}\]/i.test(text)) {
    return "For explicit agent requests use the named teammate, preferring the bracketed ID. Ignore quoted examples. Do not create agents.";
  }
  const matches = rankSpecialists(profiles, text, outcomes, model);
  const best = matches[0];
  const selection =
    best && (!matches[1] || best.score >= matches[1].score * 1.15)
      ? "For a matching single assignment call agent action run with agent auto. Orbit ranks qualified specialists using project outcomes. The current leading ID is " +
        best.id +
        "."
      : best
        ? "Use agent action list to disambiguate the closest matches by context. Ranked IDs " +
          matches
            .slice(0, 3)
            .map((m) => m.id)
            .join(", ") +
          "."
        : "For an assignment use agent action list and select the closest existing teammate by meaning and context.";
  return [
    "Orbit automatic routing for this turn. Explicit owner choices, @mentions, scope and permissions take precedence.",
    "Handle work directly when you can complete it safely yourself. When specialist help is needed use the Orbit agent tool without requiring a mention. " +
      selection,
    "For one question requiring a second opinion use agent action consult. For coordinated local design, implementation and independent review, have the manager use action split with coordinated=true on the implementation brief. Honor the owner's permission and routing choices.",
    "For multiple specialties use a manager and split. For consequential changes include an independent read-only reviewer after the implementation, with explicit acceptance criteria. Never let an author certify their own changes. For a follow-up continue the existing assignment. Avoid duplicate launches.",
    "In a split, record a real assignment deadline as Due: YYYY-MM-DD on a separate instruction line. For mandatory local prerequisites only, add one Requires tool: executable or Requires skill: assigned-id line per requirement. Never invent dates or requirements.",
    "Handle greetings, acknowledgments, status checks and ordinary conversation directly. Do not delegate if the user opts out.",
    "Never create agents. Orbit checks live availability and copies a specialist only when busy.",
  ].join(" ");
}
