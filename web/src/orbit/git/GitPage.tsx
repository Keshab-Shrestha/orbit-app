import { useNavigate } from "@tanstack/react-router";
import { ArrowDownToLine, ArrowLeft, ArrowUpFromLine, Check, ChevronsUpDown, ExternalLink, FolderGit2, GitBranch, GitBranchPlus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { SidebarInset } from "../../components/ui/sidebar";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { RouteSurface, RouteSurfaceHeader } from "../../synara/RouteSurface";
import { Modal } from "../helpers/Modal";
import { readWorkspaceChoice, writeWorkspaceChoice } from "../overview/workspaceChoice";
import { useVoiceActions } from "../voice/voiceActions";
import { readCommand, readGit, readGitOverview, runGit, showCommand, type GitBrief, type GitLook, type GitState } from "./gitClient";
import { GitConsole, type Entry } from "./GitConsole";
import { GitDetail } from "./GitDetail";
import { ChangesList, HistoryList, pushArgs, type Run, type Selection } from "./GitList";
import { GitTabs } from "./GitTabs";
import "../orbit.css";
import "./git.css";

const ENTRIES_MAX = 60;
const MORE_COMMITS = 60;
const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? "" : "s"}`;
let nextId = 1;

function statusLine(git: GitState): string {
  const conflicts = git.files.filter((file) => file.work === "U").length;
  return [
    conflicts ? count(conflicts, "conflict") : "",
    git.changed ? count(git.changed, "changed file") : "No changes",
    git.ahead ? `${git.ahead} to push` : "",
    git.behind ? `${git.behind} to pull` : "",
    !git.remotes.length ? "No remote" : !git.upstream && git.branch ? "Branch not uploaded yet" : !git.ahead && !git.behind ? "In step with " + git.upstream : "",
  ].filter(Boolean).join(" · ");
}
const briefLine = (brief: GitBrief | undefined) => !brief ? "" : !brief.repo ? "No git" :
  [brief.changed ? count(brief.changed, "change") : "", brief.ahead ? `${brief.ahead} to push` : "", brief.behind ? `${brief.behind} to pull` : ""].filter(Boolean).join(" · ") || "Clean";

/** The choice of the owner while it is still there. Without one, the first row, so the page is never empty. */
function chosenIn(git: GitState, view: "changes" | "history", wanted: Selection | undefined): Selection | null {
  if (view === "history") return wanted?.kind === "commit" && git.commits.some((row) => row.id === wanted.id) ? wanted : git.commits[0] ? { kind: "commit", id: git.commits[0].id } : null;
  const has = (path: string, staged: boolean) => git.files.some((row) => row.path === path && (staged ? row.staged : row.work));
  if (wanted?.kind === "file") {
    if (has(wanted.path, wanted.staged)) return wanted;
    // A file that was staged moves to the other list.
    if (has(wanted.path, !wanted.staged)) return { ...wanted, staged: !wanted.staged };
  }
  const first = git.files.find((row) => row.staged) ?? git.files[0];
  return first ? { kind: "file", path: first.path, staged: !!first.staged } : null;
}

/** Git for one project at a time. Every button runs one git command in the folder of the project. There is no AI. */
export function GitPage({ project: wanted, view }: { readonly project?: string | undefined; readonly view: "changes" | "history" }) {
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const projects = useProjects().filter((project) => project.environmentId === primary && !project.archivedAt && !project.isScratch);
  const wantedId = wanted ?? readWorkspaceChoice();
  const project = projects.find((row) => row.id === wantedId) ?? projects[0];
  const id = project?.id ?? "";
  const [looks, setLooks] = useState<Record<string, GitLook | { readonly error: string }>>({});
  const [logs, setLogs] = useState<Record<string, ReadonlyArray<Entry>>>({});
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [working, setWorking] = useState<ReadonlyArray<string>>([]);
  const [question, setQuestion] = useState<{ readonly command: string; readonly why: string; readonly answer: (yes: boolean) => void } | null>(null);
  const [branchName, setBranchName] = useState<string | null>(null);
  const running = useRef(new Set<string>());
  const asked = useRef<Record<string, number>>({});
  const limits = useRef<Record<string, number>>({});
  const [briefs, setBriefs] = useState<ReadonlyArray<GitBrief>>([]);
  const [picks, setPicks] = useState<Record<string, Selection>>({});
  /** On a phone, one side shows at a time. */
  const [detail, setDetail] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);

  const look = useCallback(async (target: string) => {
    const turn = (asked.current[target] = (asked.current[target] ?? 0) + 1);
    const next = await readGit(target, limits.current[target]).catch((cause: unknown) => ({ error: cause instanceof Error ? cause.message : "Git is not available." }));
    // A slow answer must not replace a newer one.
    if (asked.current[target] === turn) setLooks((now) => ({ ...now, [target]: next }));
  }, []);
  useEffect(() => {
    if (!id) return;
    void look(id);
    const again = () => void look(id);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [id, look]);

  const readBriefs = () => void readGitOverview().then((next) => setBriefs(next.projects), () => setBriefs([]));

  const add = (target: string, entry: Entry) => setLogs((now) => ({ ...now, [target]: [...(now[target] ?? []).filter((row) => row.id !== entry.id), entry].slice(-ENTRIES_MAX) }));
  /** Runs the commands one after the other and stops at the first one that fails. */
  const run: Run = async (...commands) => {
    const target = id;
    if (!target || running.current.has(target)) return false;
    running.current.add(target);
    setWorking([...running.current]);
    let ok = true;
    for (const args of commands) {
      const entry = { id: nextId++, command: showCommand(args) };
      add(target, { ...entry, output: "", state: "running" });
      try {
        let done = await runGit(target, args, false);
        if ("confirm" in done) {
          const why = done.confirm;
          const yes = await new Promise<boolean>((answer) => setQuestion({ command: entry.command, why, answer }));
          setQuestion(null);
          if (!yes) {
            add(target, { ...entry, output: "You stopped this command. Git did not run it.", state: "stopped" });
            ok = false;
            break;
          }
          done = await runGit(target, args, true);
        }
        if ("confirm" in done) throw new Error("Git did not run.");
        ok = done.code === 0;
        add(target, { ...entry, output: done.output, state: ok ? "done" : "failed" });
        // The reason why a button did not work is in the output.
        if (!ok) setConsoleOpen(true);
      } catch (cause) {
        ok = false;
        setConsoleOpen(true);
        add(target, { ...entry, output: cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : "Git took too long. Check the state before you try again.", state: "failed" });
      }
      if (!ok) break;
    }
    await look(target);
    running.current.delete(target);
    setWorking([...running.current]);
    return ok;
  };
  const onLine = async (line: string) => {
    const read = readCommand(line);
    if ("args" in read) return run(read.args);
    add(id, { id: nextId++, command: line, output: read.error, state: "failed" });
    return false;
  };
  const choose = (next: string) => {
    writeWorkspaceChoice(next);
    setDetail(false);
    void navigate({ to: "/git", search: { project: next, ...(view === "history" ? { view } : {}) }, replace: true });
  };

  const busy = working.includes(id);
  const state = looks[id];
  const git = state && "repo" in state && state.repo ? state : null;
  useVoiceActions([
    { phrases: ["git status", "show git status"], run: () => (git && project ? `${project.title}. ${statusLine(git)}` : "Git is not ready.") },
  ]);

  const chosen = git ? chosenIn(git, view, picks[`${id}:${view}`]) : null;
  const pick = (next: Selection) => {
    setPicks((now) => ({ ...now, [`${id}:${view}`]: next }));
    setDetail(true);
  };
  const unsent = !!git && !git.upstream && !!git.branch && git.born && git.remotes.length > 0;
  /** What to do next with the remote. It is the filled button when nothing waits for a commit. */
  const next = !git ? "" : git.behind ? "pull" : git.ahead || unsent ? "push" : "";
  const tone = (step: string) => (next === step ? (git?.changed ? "subtle" as const : "default" as const) : "ghost" as const);

  const body = !project ? <p className="git-note git-middle">Add a project first. Then you can use git here.</p>
    : !state ? <p className="git-note git-middle" role="status">Reading {project.title}…</p>
    : "error" in state ? <div className="git-empty"><p>{state.error}</p><Button size="sm" shape="capsule" variant="outline" onClick={() => void look(id)}>Try again</Button></div>
    : !git ? (
      <div className="git-empty">
        <FolderGit2 aria-hidden />
        <h2>{project.title} does not use git yet</h2>
        <p>Git keeps a history of your files and lets you upload them.</p>
        <Button size="sm" shape="capsule" disabled={busy} onClick={() => void run(["init", "-b", "main"])}>Start using git</Button>
      </div>
    ) : (
      <>
        <section className="git-bar" aria-label="Branch and remote">
          <Menu>
            <MenuTrigger render={<Button size="sm" shape="capsule" variant="subtle" disabled={busy} aria-label={`Branch ${git.branch || "none"}. Change branch`} />}>
              <GitBranch aria-hidden /><span className="git-name">{git.branch || "No branch"}</span><ChevronsUpDown aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start" className="max-h-96">
              <MenuItem onClick={() => setBranchName("")}><GitBranchPlus aria-hidden />New branch…</MenuItem>
              {git.branches.length > 0 && <MenuSeparator />}
              <MenuRadioGroup value={git.branch} onValueChange={(name: string) => { if (name !== git.branch) void run(["switch", name]); }}>
                {git.branches.map((name) => <MenuRadioItem key={name} value={name}>{name}</MenuRadioItem>)}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
          <p role="status">{busy ? "Git is working…" : statusLine(git)}</p>
          {git.github && git.upstream && git.branch && !/^(?:main|master)$/.test(git.branch) && (
            <Button size="sm" shape="capsule" variant="ghost" render={<a href={`${git.github}/compare/${encodeURIComponent(git.branch)}?expand=1`} target="_blank" rel="noreferrer" />}><ExternalLink aria-hidden />Create pull request</Button>
          )}
          <div className="git-sync">
            <Button size="sm" shape="capsule" variant="ghost" disabled={busy || !git.remotes.length} title="Look for new commits on the remote" onClick={() => void run(["fetch", "--all"])}><RefreshCw aria-hidden />Fetch</Button>
            <Button size="sm" shape="capsule" variant={tone("pull")} disabled={busy || !git.upstream} title={git.ahead && git.behind ? "Get the new commits and join them with yours" : "Get the new commits"} onClick={() => void run(git.ahead && git.behind ? ["pull", "--no-rebase"] : ["pull"])}><ArrowDownToLine aria-hidden />Pull{git.behind ? ` ${git.behind}` : ""}</Button>
            <Button size="sm" shape="capsule" variant={tone("push")} disabled={busy || !git.remotes.length || !git.branch || !git.born} title={unsent ? "Upload this branch for the first time" : "Upload your commits"} onClick={() => void run(pushArgs(git))}><ArrowUpFromLine aria-hidden />{unsent ? "Publish" : "Push"}{git.ahead ? ` ${git.ahead}` : ""}</Button>
          </div>
        </section>
        <div className="git-split" data-detail={detail || undefined}>
          <div className="git-side">
            {view === "history"
              ? <HistoryList git={git} busy={busy} chosen={chosen} pick={pick} onMore={() => { limits.current[id] = git.commits.length + MORE_COMMITS; void look(id); }} />
              : <ChangesList git={git} busy={busy} run={run} chosen={chosen} pick={pick} message={messages[id] ?? ""} setMessage={(text) => setMessages((now) => ({ ...now, [id]: text }))} />}
            {git.inside && <p className="git-note">This project is the folder {git.inside} of a larger repository. This page shows only that folder, but push, pull and putting aside use the whole repository.</p>}
          </div>
          <div className="git-main">
            <button type="button" className="git-back" onClick={() => setDetail(false)}><ArrowLeft aria-hidden />{view === "history" ? "History" : "Changes"}</button>
            <div className="git-view"><GitDetail project={id} git={git} chosen={chosen} busy={busy} run={run} /></div>
            <GitConsole key={id} entries={logs[id] ?? []} busy={busy} run={run} onLine={onLine} open={consoleOpen} setOpen={setConsoleOpen} />
          </div>
        </div>
      </>
    );

  return (
    <SidebarInset role="main" data-orbit-page="git" className="h-dvh min-h-0 overflow-hidden overscroll-y-none text-[var(--orbit-fg)]">
      <RouteSurface>
        <RouteSurfaceHeader>
          <h1 className="orbit-page-title">Git</h1>
          {project && (
            <Menu onOpenChange={(open: boolean) => { if (open) readBriefs(); }}>
              <MenuTrigger render={<Button size="sm" shape="capsule" variant="ghost" aria-label={`Project ${project.title}. Change project`} />}>
                <span className="git-name">{project.title}</span><ChevronsUpDown aria-hidden />
              </MenuTrigger>
              <MenuPopup align="start" className="max-h-[70vh] min-w-72">
                <MenuRadioGroup value={id} onValueChange={choose}>
                  {projects.map((row) => (
                    <MenuRadioItem key={row.id} value={row.id}>
                      <span className="git-project"><span>{row.title}</span><small>{working.includes(row.id) ? "Git is working…" : briefLine(briefs.find((brief) => brief.id === row.id))}</small></span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          )}
          <div className="ml-auto"><GitTabs view={view} project={id} /></div>
        </RouteSurfaceHeader>
        <div className="git-page">{body}</div>
      </RouteSurface>
      {question && (
        <Modal size="small" title="Are you sure?" onClose={() => question.answer(false)}>
          <div className="flex flex-col gap-4 text-sm">
            <p>{question.why}</p>
            <code className="rounded-lg bg-muted px-3 py-2 text-xs [overflow-wrap:anywhere]">{question.command}</code>
            <div className="flex justify-end gap-2">
              <Button size="orbit" variant="outline" onClick={() => question.answer(false)}>Cancel</Button>
              <Button size="orbit" variant="destructive" onClick={() => question.answer(true)}>Run it</Button>
            </div>
          </div>
        </Modal>
      )}
      {branchName !== null && (
        <Modal size="small" title="New branch" onClose={() => setBranchName(null)}>
          <form className="flex flex-col gap-4 text-sm" onSubmit={(event) => {
            event.preventDefault();
            const name = branchName.trim().replace(/\s+/g, "-");
            if (!name || name.startsWith("-")) return;
            setBranchName(null);
            void run(["switch", "-c", name]);
          }}>
            <input autoFocus aria-label="Branch name" placeholder="my-new-idea" className="h-9 rounded-lg border bg-transparent px-3" value={branchName} onChange={(event) => setBranchName(event.target.value)} />
            <p className="text-xs text-muted-foreground">It starts from {git?.branch || "the current commit"}. Your changes come with you.</p>
            <Button type="submit" size="orbit" className="self-end" disabled={!branchName.trim()}><Check aria-hidden />Create branch</Button>
          </form>
        </Modal>
      )}
    </SidebarInset>
  );
}
