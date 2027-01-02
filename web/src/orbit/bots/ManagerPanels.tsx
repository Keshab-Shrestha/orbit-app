import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { useOrbitApi } from "../api";
import { managerRequest, shareTeam, useTeam, type LearnedSkill, type Manager, type ManagerFields, type Team } from "./managerClient";
import { refreshBots, useBots, useOpenBotChat } from "./useBots";
import "./bots.css";

const message = (error: unknown) => (error instanceof Error ? error.message : "That did not work.");
const field = "rounded-xl border bg-background px-3 py-1.5 text-sm";

const activeLessons = (manager: Manager) => manager.lessons.filter((line) => !manager.lessonScores.some((score) => score.resting && score.line === line));

/** What the agent of a specialist reads before each task. */
const soulOf = (manager: Manager, skills: ReadonlyArray<LearnedSkill>) =>
  [
    `You are ${manager.name}, a specialist.`,
    manager.personality && `Your personality. It sets how you talk and decide, never what you may do:\n${manager.personality}`,
    manager.rules && `Rules:\n${manager.rules}`,
    manager.skills.length && `Skills: ${manager.skills.join(", ")}`,
    manager.preferences.length && `Preferences of the owner:\n${manager.preferences.map((line) => `- ${line}`).join("\n")}`,
    activeLessons(manager).length > 0 && `Lessons from earlier jobs. Follow them:\n${activeLessons(manager).map((line) => `- ${line}`).join("\n")}`,
    skills.length && `Skills learned from experience:\n${skills.map((skill) => `- ${skill.name}. When: ${skill.when} Steps: ${skill.steps}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");

/** The approved skills that a bot uses. */
const skillsOf = (team: Team, manager: string) =>
  team.learnedSkills.filter((skill) => skill.state === "kept" && (skill.for === null || skill.for.includes(manager)));

// One change to the agents at a time, across every view, so no specialist gets two agents.
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job);
  queue = run.catch(() => undefined);
  return run;
}

export function useManagerTeam(projects: number) {
  const api = useOrbitApi();
  const team = useTeam();
  const [error, setError] = useState<string | null>(null);
  /** Specialists whose agent the owner removed. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  /** Gives each specialist its agent and keeps the soul up to date. `again` also replaces a removed agent. */
  const syncAgents = useCallback((again?: string) => inTurn(async () => {
    // Read again here: an earlier turn may have linked an agent.
    let next = await managerRequest({ action: "list" });
    const specialists = new Set(next.assignments.filter((row) => !row.lead).map((row) => row.manager));
    const problems: string[] = [];
    const missing = new Set<string>();
    if (specialists.size > 0) {
      const agents = await api.agents.list();
      for (const manager of next.managers.filter((row) => specialists.has(row.id))) {
        const soul = soulOf(manager, skillsOf(next, manager.id));
        const agent = agents.find((row) => row.id === manager.agentId);
        if (!manager.agentId || (!agent && again === manager.id)) {
          // An agent from a try that stopped half way is used again.
          const spare = agents.find((row) => row.name === manager.name && row.role === "Specialist" && !next.managers.some((other) => other.agentId === row.id));
          const made = spare ?? (await api.agents.create({ name: manager.name, role: "Specialist", soul }));
          next = await managerRequest({ action: "link", manager: manager.id, agent: made.id, soul: spare ? "" : soul });
        } else if (!agent) {
          missing.add(manager.id);
        } else if (soul !== manager.synced) {
          if (agent.soul.trim() !== soul.trim()) {
            if (manager.synced && agent.soul.trim() !== manager.synced.trim()) {
              problems.push(`You edited the soul of ${manager.name}, so Orbit did not change it.`);
              continue;
            }
            await api.helpers.saveSoul(agent.id, { text: soul });
          }
          next = await managerRequest({ action: "link", manager: manager.id, agent: agent.id, soul });
        }
      }
    }
    shareTeam(next);
    setGone(missing);
    if (problems.length > 0) throw new Error(problems.join(" "));
  }), [api]);
  const send = useCallback(async (fields: ManagerFields) => {
    setError(null);
    try {
      shareTeam(await managerRequest(fields));
      if (fields.action !== "list") refreshBots();
    } catch (failure) {
      setError(message(failure));
      return false;
    }
    // The change is saved. A problem with an agent is shown, and the next load tries again.
    await syncAgents().catch((failure) => setError(message(failure)));
    return true;
  }, [syncAgents]);
  const createAgent = useCallback((manager: string) => {
    setError(null);
    syncAgents(manager).catch((failure) => setError(message(failure)));
  }, [syncAgents]);
  useEffect(() => {
    void send({ action: "list" });
  }, [projects, send]);
  return { team, error, send, gone, createAgent };
}
export type Managers = ReturnType<typeof useManagerTeam>;

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

/** What one manager knows. It goes with the manager to every project. */
export function EditBot({ manager, editRules, managers, done }: { readonly manager: Manager; readonly editRules: boolean; readonly managers: Managers; readonly done: () => void }) {
  const [name, setName] = useState(manager.name);
  const [personality, setPersonality] = useState(manager.personality);
  const [lessons, setLessons] = useState(manager.lessons.join("\n"));
  const [skills, setSkills] = useState(manager.skills.join("\n"));
  const [preferences, setPreferences] = useState(manager.preferences.join("\n"));
  const [rules, setRules] = useState(manager.rules);
  const save = async () => {
    const fields = { action: "raise" as const, manager: manager.id, name: name.trim(), personality: personality.trim(), skills: lines(skills), preferences: lines(preferences), lessons: lines(lessons) };
    if (await managers.send(editRules ? { ...fields, rules } : fields)) done();
  };
  return (
    <div className="manager-raise">
      <label className="grid gap-1 text-sm">Bot name<input maxLength={60} className={field} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Personality<textarea rows={3} maxLength={600} className={field} value={personality} placeholder="For example: Calm and direct. Says the risk first. Keeps answers short." onChange={(event) => setPersonality(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Skills, one per line<textarea rows={3} className={field} value={skills} onChange={(event) => setSkills(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Your preferences, one per line<textarea rows={4} className={field} value={preferences} onChange={(event) => setPreferences(event.target.value)} /></label>
      <label className="grid gap-1 text-sm">Lessons from jobs, one per line<textarea rows={4} className={field} value={lessons} onChange={(event) => setLessons(event.target.value)} /></label>
      {editRules && <label className="grid gap-1 text-sm">Rules<textarea rows={3} className={field} value={rules} onChange={(event) => setRules(event.target.value)} /></label>}
      <p className="text-xs text-muted-foreground">These work from your next message. They go to every project of this bot, so keep project secrets out.</p>
      <div className="flex gap-2">
        <Button type="button" size="orbit" onClick={() => void save()}>Save</Button>
        <Button type="button" size="orbit" variant="outline" onClick={done}>Cancel</Button>
      </div>
    </div>
  );
}

/** A new profile from the service gives the form a fresh start. */
export const botKey = (manager: Manager) => JSON.stringify([manager.name, manager.personality, manager.skills, manager.preferences, manager.lessons, manager.rules]);

// The project that Chats has just added and that still needs its manager.
let asked: string | null = null;
const listeners = new Set<() => void>();
export function askForManager(project: string | null): void {
  asked = project;
  if (project) refreshBots();
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function AssignManagerHost() {
  const project = useSyncExternalStore(subscribe, () => asked);
  return project === null ? null : <AssignManagerWindow key={project} project={project} />;
}

function AssignManagerWindow({ project }: { readonly project: string }) {
  const bots = useBots();
  const managers = useManagerTeam(bots.length);
  const openBot = useOpenBotChat();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const target = bots.find((bot) => bot.project === project);
  const alreadyOnProject = new Set(managers.team.assignments.filter((row) => row.project === project).map((row) => row.manager));
  const availableManagers = managers.team.managers.filter((manager) => !alreadyOnProject.has(manager.id));
  const close = () => askForManager(null);
  // The list shows the new project after a short time.
  if (!target) return null;
  const choose = async (fields: ManagerFields) => {
    setBusy(true);
    const done = await managers.send(fields);
    setBusy(false);
    if (!done) return;
    close();
    void openBot(project);
  };
  return (
    <div role="dialog" aria-label="Choose a manager" className="fixed inset-0 z-50 flex items-center justify-center bg-background/60 p-4 backdrop-blur-sm" onKeyDown={(event) => event.key === "Escape" && close()}>
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-3xl border bg-background p-6 shadow-2xl">
        <h2 className="text-lg font-semibold">Who will manage {target.projectName}?</h2>
        <div className="mt-4 grid gap-2">
          <form
            className="rounded-2xl border p-4"
            onSubmit={(event) => {
              event.preventDefault();
              void choose({ action: "new", project, name: name.trim() });
            }}
          >
            <span className="font-medium">New manager</span>
            <div className="mt-2 flex gap-2">
              <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Name (optional)" aria-label="Manager name" maxLength={60} className={`${field} min-w-0 flex-1`} />
              <Button type="submit" size="orbit" variant="outline" disabled={busy}>Create</Button>
            </div>
          </form>
          {availableManagers.map((manager) => (
            <button key={manager.id} type="button" className="rounded-2xl border p-4 text-left hover:bg-muted disabled:opacity-40" disabled={busy} onClick={() => void choose({ action: "assign", project, manager: manager.id })}>
              <span className="font-medium">{manager.name} · existing manager</span>
              <span className="block text-sm text-muted-foreground">Brings its name, personality, rules, skills, preferences and lessons. Project notes start fresh.</span>
            </button>
          ))}
        </div>
        {managers.error && <p role="alert" className="mt-3 text-sm text-[var(--orbit-danger)]">{managers.error}</p>}
        <button type="button" className="mt-4 text-sm text-muted-foreground" onClick={close}>Skip for now</button>
      </div>
    </div>
  );
}
