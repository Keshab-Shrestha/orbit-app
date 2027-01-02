// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Registry mutations synchronously write one local file while the shared manager lock is held.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as Semaphore from "effect/Semaphore";

import { lessonCode, lessonScores } from "./LessonScore.ts";
import { LESSONS_MAX, SKILLS_MAX, troubleKinds, withRecord, type JobRating, type JobRecord, type ManagerSkill, type SkillDraft } from "./ManagerGrowth.ts";

/** One process-wide gate for manager registry reads that turn into writes. */
export const managerRegistryLock = Semaphore.makeUnsafe(1);

export interface ManagerIdentity {
  id: string; name: string; rules: string; skills: string[]; preferences: string[];
  proposals?: string[]; dismissed?: string[]; agentId?: string; synced?: string;
  /** How it talks and decides, in the words of the owner. */
  personality?: string;
  /** What its jobs taught it. The owner approved each line. */
  lessons?: string[]; lessonProposals?: string[];
  /** See LessonScore.ts: the trouble that taught a lesson, and the lessons that the owner keeps. Both use lesson codes. */
  lessonKinds?: Record<string, string[]>; keptLessons?: string[];
  /** Lessons that a lead passed on because they went well: the lesson code, and the lead. */
  taught?: Record<string, string>;
  /** Projects where the owner does not want this helper as the lead. */
  notLead?: string[];
  jobs?: JobRecord[];
  createdAt: string; updatedAt: string;
}
export interface ManagerAssignment { managerId: string; projectId: string; lead: boolean; assignedAt: string }
/** A helper that did enough good work on a project to lead it. */
export interface Promotion { project: string; manager: string; good: number; fix: number }
const PROMOTE_GOOD = 5;
/** At most one job that needs a fix for each five good ones. */
const PROMOTE_FIX = 0.2;
export interface PendingLeadSync { managerId: string; projectId: string; name: string; rules: string }

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): value is string => typeof value === "string";
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(str);
const isJob = (job: unknown): boolean => record(job) && [job.goal, job.project, job.title, job.at].every(str) && typeof job.done === "boolean" && strings(job.trouble) &&
  (job.rating === undefined || job.rating === "good" || job.rating === "fix") && (job.used === undefined || strings(job.used));
const isSkill = (skill: unknown): boolean => record(skill) && [skill.id, skill.name, skill.when, skill.steps, skill.by].every(str) &&
  (skill.for === null || strings(skill.for)) && ["waiting", "kept", "dropped"].includes(skill.state as string);
function validateRegistry(value: unknown): { managers: ManagerIdentity[]; assignments: ManagerAssignment[]; pendingLeadSyncs: PendingLeadSync[]; skills: ManagerSkill[] } {
  if (!record(value) || (value.version !== undefined && value.version !== 1) || !Array.isArray(value.managers) || !Array.isArray(value.assignments)) throw new Error("Invalid manager registry structure; file was preserved");
  const managers: ManagerIdentity[] = [];
  const ids = new Set<string>();
  for (const raw of value.managers) {
    if (!Array.isArray(raw) || raw.length !== 2 || !str(raw[0]) || !record(raw[1])) throw new Error("Invalid manager registry entry; file was preserved");
    const [id, m] = raw;
    if (ids.has(id) || m.id !== id || !str(m.name) || !str(m.rules) || !strings(m.skills) || !strings(m.preferences) || !str(m.createdAt) || !str(m.updatedAt) ||
      (m.proposals !== undefined && !strings(m.proposals)) || (m.dismissed !== undefined && !strings(m.dismissed)) ||
      (m.personality !== undefined && !str(m.personality)) || (m.lessons !== undefined && !strings(m.lessons)) ||
      (m.lessonProposals !== undefined && !strings(m.lessonProposals)) || (m.jobs !== undefined && !(Array.isArray(m.jobs) && m.jobs.every(isJob))) ||
      (m.lessonKinds !== undefined && !(record(m.lessonKinds) && Object.values(m.lessonKinds).every(strings))) || (m.keptLessons !== undefined && !strings(m.keptLessons)) ||
      (m.taught !== undefined && !(record(m.taught) && Object.values(m.taught).every(str))) || (m.notLead !== undefined && !strings(m.notLead)) ||
      (m.agentId !== undefined && !str(m.agentId)) || (m.synced !== undefined && !str(m.synced))) throw new Error("Invalid manager identity; file was preserved");
    ids.add(id);
    managers.push(m as unknown as ManagerIdentity);
  }
  const assignments: ManagerAssignment[] = [];
  const pairs = new Set<string>();
  const leads = new Set<string>();
  for (const raw of value.assignments) {
    if (!record(raw) || !str(raw.managerId) || !str(raw.projectId) || typeof raw.lead !== "boolean" || !str(raw.assignedAt) || !ids.has(raw.managerId)) throw new Error("Invalid manager assignment; file was preserved");
    const pair = `${raw.projectId}\0${raw.managerId}`;
    if (pairs.has(pair) || (raw.lead && leads.has(raw.projectId))) throw new Error("Duplicate manager assignment or project lead; file was preserved");
    pairs.add(pair);
    if (raw.lead) leads.add(raw.projectId);
    assignments.push(raw as unknown as ManagerAssignment);
  }
  const pendingLeadSyncs: PendingLeadSync[] = [];
  const pendingProjects = new Set<string>();
  if (value.pendingLeadSyncs !== undefined && !Array.isArray(value.pendingLeadSyncs)) throw new Error("Invalid pending manager sync; file was preserved");
  for (const raw of value.pendingLeadSyncs ?? []) {
    if (!record(raw) || !str(raw.managerId) || !ids.has(raw.managerId) || !str(raw.projectId) || !str(raw.name) || !str(raw.rules) || pendingProjects.has(raw.projectId) || !assignments.some((row) => row.projectId === raw.projectId && row.managerId === raw.managerId && row.lead)) throw new Error("Invalid pending manager sync; file was preserved");
    pendingProjects.add(raw.projectId);
    pendingLeadSyncs.push(raw as unknown as PendingLeadSync);
  }
  if (value.skills !== undefined && !(Array.isArray(value.skills) && value.skills.every(isSkill))) throw new Error("Invalid manager skill; file was preserved");
  return { managers, assignments, pendingLeadSyncs, skills: (value.skills ?? []) as ManagerSkill[] };
}

export class ManagerRegistry {
  protected managers = new Map<string, ManagerIdentity>();
  protected assignments: ManagerAssignment[] = [];
  create(name: string, rules = ""): ManagerIdentity {
    const m: ManagerIdentity = { id: randomUUID(), name, rules, skills: [], preferences: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    this.managers.set(m.id, m); return m;
  }
  createAssigned(name: string, rules: string, projectId: string, lead = false): ManagerIdentity {
    const manager = this.create(name, rules);
    this.assign(manager.id, projectId, lead);
    return manager;
  }
  rename(id: string, name: string) { const m = this.must(id); m.name = name; m.updatedAt = new Date().toISOString(); return m; }
  learn(id: string, preference: string) { const m = this.must(id); if (!m.preferences.includes(preference)) m.preferences.push(preference); return m; }
  assign(managerId: string, projectId: string, lead = false) {
    this.must(managerId);
    const existing = this.assignments.find(a => a.managerId === managerId && a.projectId === projectId);
    const currentLead = this.assignments.find(a => a.projectId === projectId && a.lead);
    if (existing) {
      if (lead && !existing.lead) {
        this.assignments = this.assignments.map(a => a.projectId === projectId ? { ...a, lead: a.managerId === managerId } : a);
        return this.assignments.find(a => a.managerId === managerId && a.projectId === projectId)!;
      }
      return existing;
    }
    if (lead) this.assignments = this.assignments.map(a => a.projectId === projectId ? { ...a, lead: false } : a);
    const assignment = { managerId, projectId, lead: lead || currentLead === undefined, assignedAt: new Date().toISOString() };
    this.assignments.push(assignment); return assignment;
  }
  managersForProject(projectId: string) { return this.assignments.filter(a => a.projectId === projectId).map(a => ({ ...this.must(a.managerId), lead: a.lead })); }
  leadForProject(projectId: string) { const leads = this.assignments.filter(a => a.projectId === projectId && a.lead); if (leads.length > 1) throw new Error(`Project ${projectId} has multiple leads`); return leads[0] ? { ...this.must(leads[0].managerId), lead: true } : null; }
  projectsForManager(managerId: string) { return this.assignments.filter(a => a.managerId === managerId); }
  protected must(id: string) { const m = this.managers.get(id); if (!m) throw new Error(`Unknown manager ${id}`); return m; }
}

export class PersistentManagerRegistry extends ManagerRegistry {
  protected pendingLeadSyncs: PendingLeadSync[] = [];
  protected skills: ManagerSkill[] = [];
  readonly file: string;
  constructor(file: string) {
    super();
    this.file = file;
    try {
      const loaded = validateRegistry(JSON.parse(readFileSync(file, "utf8")));
      this.managers = new Map(loaded.managers.map(m => [m.id, m]));
      this.assignments = loaded.assignments;
      this.pendingLeadSyncs = loaded.pendingLeadSyncs;
      this.skills = loaded.skills;
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return;
      throw error;
    }
  }
  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    try { writeFileSync(tmp, JSON.stringify({ version: 1, managers: [...this.managers], assignments: this.assignments, pendingLeadSyncs: this.pendingLeadSyncs, skills: this.skills }, null, 2), { flag: "wx", mode: 0o600 }); renameSync(tmp, this.file); }
    catch (error) { throw error; }
  }
  override createAssigned(name: string, rules: string, projectId: string, lead = false) {
    const manager = super.create(name, rules);
    super.assign(manager.id, projectId, lead);
    this.save();
    return manager;
  }
  teach(id: string, name: string, rules: string) { const m = this.must(id); m.name = name; m.rules = rules; this.save(); }
  list() { return [...this.managers.values()]; }
  links() { return [...this.assignments]; }
  pendingLeadSyncsList() { return [...this.pendingLeadSyncs]; }
  stageLeadSync(projectId: string, managerId: string, name: string, rules: string, removeManagerId?: string) {
    const manager = this.must(managerId);
    manager.name = name;
    manager.rules = rules;
    manager.updatedAt = new Date().toISOString();
    const existing = this.assignments.find((row) => row.projectId === projectId && row.managerId === managerId);
    // The owner has just chosen, so Orbit must not suggest the earlier lead again.
    const before = this.assignments.find((row) => row.projectId === projectId && row.lead && row.managerId !== managerId);
    if (before) { const old = this.must(before.managerId); old.notLead = [...new Set([...(old.notLead ?? []), projectId])]; }
    if (manager.notLead) manager.notLead = manager.notLead.filter((id) => id !== projectId);
    this.assignments = this.assignments
      .filter((row) => !(row.projectId === projectId && row.managerId === removeManagerId))
      .map((row) => row.projectId === projectId ? { ...row, lead: row.managerId === managerId } : row);
    if (!existing) this.assignments.push({ managerId, projectId, lead: true, assignedAt: new Date().toISOString() });
    this.pendingLeadSyncs = [...this.pendingLeadSyncs.filter((row) => row.projectId !== projectId), { managerId, projectId, name, rules }];
    this.save();
  }
  finishLeadSync(projectId: string) {
    this.pendingLeadSyncs = this.pendingLeadSyncs.filter((row) => row.projectId !== projectId);
    this.save();
  }
  find(id: string) { return this.managers.get(id) ?? null; }
  unassign(managerId: string, projectId: string) {
    const assignment = this.assignments.find((row) => row.managerId === managerId && row.projectId === projectId);
    if (assignment?.lead && !this.assignments.some((row) => row.projectId === projectId && row.lead && row.managerId !== managerId)) {
      throw new Error("A project must keep a lead manager.");
    }
    this.assignments = this.assignments.filter((row) => !(row.managerId === managerId && row.projectId === projectId));
    this.save();
  }
  profile(id: string, p: { name?: string; rules?: string; personality?: string; skills?: readonly string[]; preferences?: readonly string[]; lessons?: readonly string[] }) {
    const m = this.must(id); const clean = (items: readonly string[]) => [...new Set(items.map(i => i.trim()).filter(Boolean))];
    const renamed = p.name !== undefined && p.name !== m.name;
    if (p.name !== undefined) m.name = p.name.trim();
    if (p.rules !== undefined) m.rules = p.rules.trim();
    if (p.personality !== undefined) m.personality = p.personality.trim();
    if (p.lessons) {
      const lessons = clean(p.lessons);
      // A lesson that the owner takes out must not come back by itself.
      m.dismissed = [...(m.dismissed ?? []), ...(m.lessons ?? []).filter((line) => !lessons.includes(line))].slice(-50);
      m.lessons = lessons;
    }
    if (p.skills) m.skills = clean(p.skills);
    if (p.preferences) m.preferences = clean(p.preferences);
    if (renamed) {
      m.updatedAt = new Date().toISOString();
      const leadProjects = this.assignments.filter((row) => row.managerId === id && row.lead);
      const projects = new Set(leadProjects.map((row) => row.projectId));
      this.pendingLeadSyncs = [
        ...this.pendingLeadSyncs.filter((row) => !projects.has(row.projectId)),
        ...leadProjects.map((row) => ({ managerId: id, projectId: row.projectId, name: m.name, rules: m.rules })),
      ];
    }
    this.save(); return m;
  }
  link(id: string, agentId: string, synced: string) { const m = this.must(id); m.agentId = agentId; m.synced = synced; this.save(); }
  inherit(from: ManagerIdentity, to: string) { const m = this.must(to); m.skills = [...from.skills]; m.preferences = [...from.preferences]; m.proposals = [...(from.proposals ?? [])]; m.dismissed = [...(from.dismissed ?? [])];
    m.personality = from.personality ?? ""; m.lessons = [...(from.lessons ?? [])]; m.lessonProposals = [...(from.lessonProposals ?? [])]; m.jobs = [...(from.jobs ?? [])];
    m.lessonKinds = { ...from.lessonKinds }; m.keptLessons = [...(from.keptLessons ?? [])];
    this.skills = this.skills.map((skill) => skill.for?.includes(from.id) ? { ...skill, for: [...skill.for, to] } : skill);
    this.save();
  }
  propose(id: string, line: string) {
    const m = this.must(id); const known = [...m.preferences, ...(m.proposals ?? []), ...(m.dismissed ?? [])].map(l => l.toLowerCase());
    if (!line || known.includes(line.toLowerCase()) || (m.proposals ?? []).length >= 20 || m.preferences.length >= 100) return;
    m.proposals = [...(m.proposals ?? []), line]; this.save();
  }
  decide(id: string, line: string, approve: boolean) {
    const m = this.must(id); if (!m.proposals?.includes(line)) return false; m.proposals = m.proposals.filter(l => l !== line);
    if (approve) m.preferences = [...m.preferences, line]; else m.dismissed = [...(m.dismissed ?? []), line].slice(-50); this.save(); return true;
  }
  recordJob(id: string, job: JobRecord) { const m = this.must(id); m.jobs = withRecord(m.jobs ?? [], job); this.save(); }
  ratings() { return new Map([...this.managers.values()].flatMap((m) => m.jobs ?? []).flatMap((job) => job.rating ? [[job.goal, job.rating] as const] : [])); }
  /** Rates a job where it was counted, also when another bot leads the project now. An older job gets its record here. */
  rateJob(leadId: string, job: JobRecord, rating: JobRating | null, helpers: ReadonlyArray<readonly [string, JobRecord]> = []) {
    const counted = [...this.managers.values()].filter((m) => m.jobs?.some((row) => row.goal === job.goal));
    if (counted.length === 0) { const lead = this.must(leadId); lead.jobs = withRecord(lead.jobs ?? [], job); counted.push(lead); }
    for (const [id, part] of helpers) {
      const helper = this.must(id);
      if (counted.includes(helper)) continue;
      helper.jobs = withRecord(helper.jobs ?? [], part); counted.push(helper);
    }
    for (const m of counted) m.jobs = m.jobs!.map(({ rating: old, ...row }) => {
      const kept = row.goal === job.goal ? rating : old;
      return kept ? { ...row, rating: kept } : row;
    });
    this.shareProven(job.project);
  }
  /** Passes the lessons of the lead that went well on to the helpers. A lesson that stops going well leaves them again. */
  shareProven(projectId: string) {
    const lead = this.leadForProject(projectId);
    if (lead) {
      const scores = lessonScores(lead);
      const proven = scores.filter((score) => score.good > score.bad && !score.resting);
      const weak = new Set(scores.filter((score) => !proven.includes(score)).map((score) => score.code));
      for (const row of this.assignments.filter((a) => a.projectId === projectId && !a.lead)) {
        const helper = this.must(row.managerId);
        const taught = { ...helper.taught };
        const isWeak = (code: string) => taught[code] === lead.id && weak.has(code) && !helper.keptLessons?.includes(code);
        const lessons = (helper.lessons ?? []).filter((line) => !isWeak(lessonCode(line)));
        const known = new Set([...lessons, ...helper.preferences, ...(helper.lessonProposals ?? []), ...(helper.dismissed ?? [])].map((line) => line.toLowerCase()));
        for (const { line, code } of proven) {
          if (known.has(line.toLowerCase()) || lessons.length >= LESSONS_MAX) continue;
          lessons.push(line); taught[code] = lead.id;
          const kinds = lead.lessonKinds?.[code];
          if (kinds) helper.lessonKinds = { ...helper.lessonKinds, [code]: kinds };
        }
        const alive = new Set(lessons.map(lessonCode));
        helper.lessons = lessons;
        helper.taught = Object.fromEntries(Object.entries(taught).filter(([code]) => alive.has(code)));
      }
    }
    this.save();
  }
  /** Helpers that the owner may want as the lead. The ratings of the owner decide. */
  promotions(): Promotion[] {
    return this.assignments.filter((row) => !row.lead).flatMap((row) => {
      const m = this.must(row.managerId);
      const jobs = (m.jobs ?? []).filter((job) => job.project === row.projectId);
      const good = jobs.filter((job) => job.rating === "good").length, fix = jobs.filter((job) => job.rating === "fix").length;
      return good >= PROMOTE_GOOD && fix <= good * PROMOTE_FIX && !m.notLead?.includes(row.projectId) ? [{ project: row.projectId, manager: m.id, good, fix }] : [];
    });
  }
  /** The owner keeps the lead of a project, so Orbit does not ask about this helper again. */
  declineLead(id: string, projectId: string) { const m = this.must(id); m.notLead = [...new Set([...(m.notLead ?? []), projectId])]; this.save(); }
  /** A bot keeps its own lesson at once. When its list is full, the lesson waits for the owner. `job` is the job whose result taught it. */
  proposeLesson(id: string, line: string, job?: string) {
    const m = this.must(id); const waiting = m.lessonProposals ?? [];
    const known = [...m.preferences, ...(m.lessons ?? []), ...waiting, ...(m.dismissed ?? [])].map((l) => l.toLowerCase());
    if (!line || known.includes(line.toLowerCase()) || waiting.length >= 20) return;
    if ((m.lessons ?? []).length < LESSONS_MAX) m.lessons = [...(m.lessons ?? []), line]; else m.lessonProposals = [...waiting, line];
    const kinds = troubleKinds(m.jobs?.find((row) => row.goal === job)?.trouble ?? []);
    if (kinds.length) {
      const alive = new Set([...(m.lessons ?? []), ...(m.lessonProposals ?? [])].map(lessonCode));
      m.lessonKinds = Object.fromEntries([...Object.entries(m.lessonKinds ?? {}), [lessonCode(line), kinds] as const].filter(([code]) => alive.has(code)));
    }
    this.save();
  }
  /** Gives the reason when the decision is refused, or an empty text. */
  decideLesson(id: string, line: string, approve: boolean): string {
    const m = this.must(id);
    if (!approve && m.lessons?.includes(line)) {
      m.lessons = m.lessons.filter((l) => l !== line); m.dismissed = [...(m.dismissed ?? []), line].slice(-50);
      this.save(); return "";
    }
    // The owner takes a resting lesson back. It stays, whatever its score is.
    if (approve && m.lessons?.includes(line)) {
      const alive = new Set(m.lessons.map(lessonCode));
      m.keptLessons = [...new Set([...(m.keptLessons ?? []), lessonCode(line)])].filter((code) => alive.has(code));
      this.save(); return "";
    }
    if (!m.lessonProposals?.includes(line)) return "That lesson is not waiting any more.";
    if (approve && (m.lessons ?? []).length >= LESSONS_MAX) return `${m.name} has ${LESSONS_MAX} lessons. Remove one first.`;
    m.lessonProposals = m.lessonProposals.filter((l) => l !== line);
    if (approve) m.lessons = [...(m.lessons ?? []), line]; else m.dismissed = [...(m.dismissed ?? []), line].slice(-50);
    this.save(); return "";
  }
  allSkills() { return this.skills.filter((skill) => skill.state !== "dropped"); }
  /** The approved skills that a bot uses: its own, those for it, and those for every bot. */
  skillsOf(id: string) { return this.skills.filter((skill) => skill.state === "kept" && (skill.for === null || skill.for.includes(id))); }
  /** A bot uses a skill for itself at once. A skill for other bots, or one more than the limit, waits for the owner. */
  proposeSkill(by: string, { target, name, when, steps }: SkillDraft) {
    const author = this.must(by);
    // A dropped skill keeps its name here, so a bot cannot propose it again.
    if (this.skills.some((skill) => skill.name.toLowerCase() === name.toLowerCase()) || this.skills.filter((skill) => skill.state === "waiting").length >= 20) return;
    const wanted = target.replace(/^@/u, "").toLowerCase();
    // Two bots can have one name, so both get it. An unknown name gives the skill only to the bot that wrote it.
    const named = [...this.managers.values()].filter((m) => m.name.toLowerCase() === wanted).map((m) => m.id);
    const ids = wanted === "me" || named.length === 0 ? [author.id] : named;
    const users = named.length === 0 && /^(?:all|every|everyone)\b/u.test(wanted) ? null : ids;
    const isOwn = users?.length === 1 && users[0] === author.id && this.skillsOf(author.id).length < SKILLS_MAX;
    this.skills = [...this.skills, { id: randomUUID(), name, when, steps, by, for: users, state: isOwn ? "kept" : "waiting" }]; this.save();
  }
  /** Keeps or drops a skill. Gives the reason when it is refused, or an empty text. */
  decideSkill(skillId: string, approve: boolean): string {
    const skill = this.skills.find((row) => row.id === skillId && row.state !== "dropped");
    if (!skill) return "That skill is not there any more.";
    if (approve && skill.state === "waiting") {
      const full = (skill.for ?? [...this.managers.keys()]).find((id) => this.skillsOf(id).length >= SKILLS_MAX);
      if (full) return `${this.must(full).name} uses ${SKILLS_MAX} learned skills. Remove one first.`;
    }
    const rest = this.skills.filter((row) => row !== skill);
    const dropped = rest.filter((row) => row.state === "dropped").slice(-50);
    this.skills = [...dropped, ...rest.filter((row) => row.state !== "dropped"), { ...skill, state: approve ? "kept" : "dropped" }];
    this.save(); return "";
  }
  override create(name: string, rules = "") { const m = super.create(name, rules); this.save(); return m; }
  override assign(managerId: string, projectId: string, lead = false) { const a = super.assign(managerId, projectId, lead); this.save(); return a; }
  override rename(id: string, name: string) { const m = super.rename(id, name); this.save(); return m; }
  override learn(id: string, preference: string) { const m = super.learn(id, preference); this.save(); return m; }
}

export function managerContext(m: ManagerIdentity, projectId: string) {
  return [`You are ${m.name}, lead manager for project ${projectId}.`, `Rules: ${m.rules || "none"}`, `Skills: ${m.skills.join(", ") || "none yet"}`, `Learned user preferences: ${m.preferences.join("; ") || "none yet"}`, "You talk to the CEO. Specialists and workers report through you. Do not create direct CEO chats for workers."].join("\n");
}
export function assertCeoCanTalk(registry: ManagerRegistry, projectId: string, managerId: string) {
  const lead = registry.leadForProject(projectId); if (!lead) throw new Error("Project has no lead manager");
  if (lead.id !== managerId) throw new Error("CEO talks only to the lead manager; specialists report through lead");
}
export function migrateProjectBots(registry: ManagerRegistry, bots: { projectId: string; name: string; rules?: string }[]) {
  return bots.map(b => { const existing = registry.leadForProject(b.projectId); if (existing) return existing; return registry.createAssigned(b.name, b.rules ?? "", b.projectId, true); });
}
export function resolveLeadChat(registry: ManagerRegistry, projectId: string) {
  const lead = registry.leadForProject(projectId); if (!lead) throw new Error(`No lead manager assigned to ${projectId}`);
  assertCeoCanTalk(registry, projectId, lead.id); return { manager: lead, context: managerContext(lead, projectId) };
}
export function summonSpecialist(registry: ManagerRegistry, projectId: string, name: string) {
  const s = registry.managersForProject(projectId).find(m => m.name.toLowerCase() === name.toLowerCase());
  if (!s || s.lead) throw new Error(`No specialist named ${name} on ${projectId}`);
  return { manager: s, context: managerContext(s, projectId), viaLead: true };
}
