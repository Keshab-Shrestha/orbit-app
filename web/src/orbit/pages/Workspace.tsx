import {macDesktop} from "../../lib/macDefaults";
import {registerWorkspace} from "../overview/workspaceChoice";
import {useLayoutEffect} from "react";
import { useVoiceActions } from "../voice/voiceActions";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { ProjectFiles } from "../overview/ProjectFiles";
import {IssueButton} from "../overview/ProjectIssues";
import { ProjectsPage } from "./Projects";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileDiff, Files, FolderOpen, GitBranch, Globe, SquareTerminal } from "lucide-react";
import { useCallback, useState } from "react";

import { useOrbitApi, useOrbitQuery, type OrbitApi, type Project } from "../api";
import { orbitPageMeta } from "../orbitPages";
import { Button } from "../../components/ui/button";
import { Tabs } from "../../components/ui/tabs";
import { QueryView, SelectBox } from "../overview/controls";
import { MissingProjectFolder, ProjectActionButtons, ProjectActionsMenu, type ProjectActionsProps } from "../overview/ProjectActions";
import { WorkspaceBrowser } from "../overview/WorkspaceBrowser";
import { WorkspaceChanges } from "../overview/WorkspaceChanges";
import { GitHistory, useGitHistoryVoice } from "../overview/GitHistory";
import { WorkspaceFiles } from "../overview/WorkspaceFiles";
import {SourceReview, type SourceSection} from "../overview/SourceReview";
import { WorkspaceGit } from "../overview/WorkspaceGit";
import { WorkspaceTerminal } from "../overview/WorkspaceTerminal";
import { readWorkspaceChoice, writeWorkspaceChoice } from "../overview/workspaceChoice";
import { RailGroup, RailPane, RailRow, useRailListOpen } from "../nav/RailPane";
import { Card, OrbitPage, EmptyState } from "../ui";

import { DeskProjects, type Desk } from "../../sky/WorkspaceDesk";
import "../../sky/workspace.css";

const meta = orbitPageMeta("workspace");

const loadProjects = (api: OrbitApi) => Promise.all([api.projects.list(), api.workspace.status()]);

/** Shown when the service has no workspace at all. */
export const WORKSPACE_NOT_CONNECTED = "Workspace: not connected yet";

/** Two projects can share a name. The parent folder then tells them apart. */
function projectLabel(project: Project, all: ReadonlyArray<Project>): string {
  const isShared = all.some((other) => other.id !== project.id && other.name === project.name);
  const parent = project.path.split("/").filter(Boolean).at(-2);
  return isShared && parent ? `${project.name} · ${parent}` : project.name;
}

type TabId = "files" | "changes" | "git" | "terminal" | "browser";
const TAB = {
  files: { label: "Files", icon: Files },
  changes: { label: "Changes", icon: FileDiff },
  git: { label: "Git", icon: GitBranch },
  terminal: { label: "Terminal", icon: SquareTerminal },
  browser: { label: "Browser", icon: Globe },
} as const;

function ProjectWorkspace({ project, readOnly, history, actions, picker }: { picker?: Pick<Desk, "project" | "projects" | "onProject"> | null; actions: Pick<ProjectActionsProps, "onMoved" | "onRemoved">; history: boolean; readonly project: Project; readonly readOnly: boolean }) {
  const api = useOrbitApi();
  const environmentId = usePrimaryEnvironmentId();
  const load = useCallback((a: OrbitApi) => a.workspace.get(project.id), [project.id]);
  const query = useOrbitQuery(["projects"], load);
  const [tab, setTab] = useState<TabId>(history ? (macDesktop ? "changes" : "git") : "files");
  const [section, setSection] = useState<SourceSection>(history ? "History" : "Changes");
  const listOpen = useRailListOpen();
  useLayoutEffect(()=>{
    if(macDesktop && !project.missing && environmentId && query.status==="ready") {
      writeWorkspaceChoice(project.id);
      return registerWorkspace(environmentId,project.path,project.id);
    }
  },[environmentId,project.path,project.id,project.missing,query.status]);

  const switchTab = (next: TabId) => {
    setTab(next);
    setSection("Changes");
    if (next === "changes" || next === "git") query.reload();
  };
  // On the Mac app, Changes holds the Git history, so there is no separate Git tab.
  const showGit = () => {
    switchTab(macDesktop ? "changes" : "git");
    setSection("History");
    return project.name + ". git";
  };
  const tabs: TabId[] = ["files", "changes", ...(macDesktop ? [] : ["git" as const]), ...(readOnly ? [] : ["terminal" as const, "browser" as const])];
  useGitHistoryVoice(!project.missing && query.status === "ready" ? query.data.log : undefined);
  useVoiceActions(!project.missing && query.status === "ready" ? [
    { phrases: ["read workspace status", "what changed"], run: () =>
      project.name + ". " + (query.data.changeCount===null?"Git status unavailable.":(query.data.changeCount??query.data.changes.length)+" changes.") + (readOnly&&!macDesktop ? " Git is read only." : "") },
    { phrases: ["show git", "open git", "show git history", "open git history"], run: showGit },
    ...tabs.filter(id => id !== "git").map(id => ({ phrases: ["show " + id, "open " + id], run: () => {
      switchTab(id);
      return project.name + ". " + id;
    } })),
  ] : []);
  const lost = query.status === "error" &&
    (("code" in query.error && query.error.code === "workspace_missing") || query.error.message.includes("longer exists"));
  // The Mac page has no page header, so a project that does not open still needs the way to the other projects.
  const wait = picker && query.status !== "ready" ? <DeskProjects {...picker} /> : null;
  if (project.missing || lost) return <>{picker && <DeskProjects {...picker} />}<MissingProjectFolder project={project} {...actions} /></>;

  return (
    <>{wait}<QueryView query={query} what="the workspace">
      {(ws) => {
        const count = ws.changeCount === null ? "?" : ws.changeCount ?? ws.changes.length;
        const rail = <RailPane fallback={null}>
            <RailGroup label={project.name}>
              {tabs.map((id) => {
                const { label, icon: Icon } = TAB[id];
                return <RailRow key={id} active={tab === id} icon={<Icon aria-hidden />} onClick={() => switchTab(id)}
                  detail={id === "changes" ? count : undefined}>{label}</RailRow>;
              })}
            </RailGroup>
          </RailPane>;
        if (picker && environmentId) return (
          <ProjectFiles environmentId={environmentId} project={project} desk={{
            ...picker, view: tab, onView: (view) => switchTab(view as TabId), changeCount: String(count), changes: ws.changes, tree: ws.tree,
            tools: <><IssueButton project={project} /><ProjectActionButtons project={project} {...actions} /></>,
            panels: [
              { id: "changes", label: "Changes", node: tab === "changes" && <SourceReview view={section} onView={setSection} workspace={ws} project={project} environmentId={environmentId} reload={query.reload} /> },
              ...(readOnly ? [] : [
                { id: "terminal", label: "Project terminal", node: <WorkspaceTerminal workspace={ws} folder={project.path} /> },
                { id: "browser", label: "Project browser", node: <WorkspaceBrowser /> },
              ]),
            ],
          }} />
        );
        return (
        <div className="flex flex-col gap-4">
          {rail}
          <div hidden={listOpen}>
            <Tabs
              label="Workspace"
              value={tab}
              onChange={switchTab}
              // Host file writes use the environment permission, independently of Git operations.
              items={tabs.map((id) => ({
                id,
                label: id === "changes" ? `Changes (${count})` : TAB[id].label,
              }))}
            />
          </div>
          <div role="tabpanel" hidden={tab !== "files"}>
            {environmentId ? <ProjectFiles environmentId={environmentId} project={project} /> : <WorkspaceFiles tree={ws.tree} />}
          </div>
          <div role="tabpanel" hidden={tab !== "changes"}>
            {macDesktop&&environmentId&&tab==="changes"?<Card className="bg-card"><SourceReview view={section} onView={setSection} workspace={ws} project={project} environmentId={environmentId} reload={query.reload}/></Card>:<WorkspaceChanges changes={ws.changes} />}
            {macDesktop&&!environmentId&&<GitHistory log={ws.log} />}
          </div>
          {macDesktop ? null : <div role="tabpanel" hidden={tab !== "git"}>
            <WorkspaceGit workspace={ws} onCommit={readOnly ? undefined : (message) => api.workspace.commit(project.id, message)} />
          </div>}
          {readOnly ? null : (
            <>
              <div role="tabpanel" hidden={tab !== "terminal"}>
                <WorkspaceTerminal workspace={ws} folder={project.path} />
              </div>
              <div role="tabpanel" hidden={tab !== "browser"}>
                <WorkspaceBrowser />
              </div>
            </>
          )}
        </div>
        );
      }}
    </QueryView></>
  );
}

function ProjectsLink() {
  return (
    <Button size="orbit" variant="outline" render={<Link to="/orbit/workspace" search={{manage:true}} />}>
      Manage projects
    </Button>
  );
}

export function WorkspacePage({manage,git}: {manage?:boolean; git?:string | undefined} = {}) {
  const projects = useOrbitQuery(["projects"], loadProjects);
  const [chosen, setChosen] = useState<string | null>(() => git ?? readWorkspaceChoice());
  const selectProject = (id: string | null) => {
    writeWorkspaceChoice(id);
    setChosen(id);
  };

  const navigate = useNavigate();
  const listOpen = useRailListOpen();
  const listed = projects.data?.[1].available ? projects.data[0].filter((p) => !p.archived) : [];
  const openId = chosen ?? listed[0]?.id;
  useVoiceActions(projects.data?.[1].available ? projects.data[0].filter(p => !p.archived).map(p => ({
    phrases: ["switch workspace to " + p.name],
    run: () => { selectProject(p.id); return p.missing ? "Workspace folder missing." : p.name; },
  })) : []);
  const rail = <RailPane fallback={null}>
        <RailGroup label="Projects" shrink>
          {listed.map((p) => (
            <RailRow key={p.id} active={!manage && p.id === openId} icon={<FolderOpen aria-hidden />} title={p.path} detail={p.missing ? "Missing" : p.branch}
              onClick={() => {
                selectProject(p.id);
                if (manage) void navigate({ to: "/orbit/workspace" });
              }}>{projectLabel(p, listed)}</RailRow>
          ))}
        </RailGroup>
      </RailPane>;
  return (
    <OrbitPage title={meta.label} description={meta.description} pageId={meta.id} width="wide" fullBleed={macDesktop && !manage}
      tabs={macDesktop ? undefined : rail}
      toolbar={manage ? <Button variant="outline" render={<Link to="/orbit/workspace" />}>Back to files</Button> : <ProjectsLink />}>
      {manage ? <ProjectsPage /> : <div className={macDesktop ? "desk-page" : "contents"}>
      <QueryView query={projects} what="projects">
        {([all, status]) => {
          if (!status.available) {
            return (
              <EmptyState
                title={WORKSPACE_NOT_CONNECTED}
                description="Files, changes, git and the terminal of a project need the workspace. Choose Manage projects to add a folder."
                action={<ProjectsLink />}
              />
            );
          }
          const usable = all.filter((p) => !p.archived);
          const project = chosen === null ? usable[0] : usable.find((p) => p.id === chosen);
          if (!project && chosen !== null) {
            return <EmptyState title="Workspace unavailable"
              description="The selected project was archived or removed."
              action={<div className="flex gap-2"><ProjectsLink />{usable.length > 0 && (
                <Button size="orbit" variant="outline" onClick={() => selectProject(null)}>Choose another project</Button>
              )}</div>} />;
          }
          if (!project) {
            return (
              <EmptyState title="No project to open" description="Add a project first. Its files, changes and git show here." action={<ProjectsLink />} />
            );
          }
          const actions = {
            onMoved: projects.reload,
            onRemoved: () => { selectProject(null); projects.reload(); },
          };
          if (macDesktop) return <ProjectWorkspace history={!!git} key={project.id + project.path} actions={actions} project={project} readOnly={status.readOnly === true}
            picker={{ project, onProject: selectProject, projects: usable.map((p) => ({ id: p.id, label: projectLabel(p, usable), detail: p.missing ? "Missing" : p.branch ?? undefined })) }} />;
          return (
            <>
              <Card className="flex flex-wrap items-center justify-between gap-3">
                <IssueButton project={project}/>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-(--orbit-live-soft) text-(--orbit-live)">
                    <FolderOpen aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold">{project.name}</h2>
                    <p className="truncate font-mono text-xs text-muted-foreground" title={project.path}>{project.path}</p>
                    {project.branch && <span className="mt-1 inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground">
                      <GitBranch aria-hidden className="size-3 shrink-0" />
                      <span className="truncate">{project.branch}</span>
                    </span>}
                  </div>
                </div>
                <label hidden={listOpen} className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  Project
                  <SelectBox className="min-w-0 max-w-56" value={project.id} onChange={(event) => selectProject(event.target.value)}>
                    {usable.map((p) => <option key={p.id} value={p.id} title={p.path.replace(/^\/(?:Users|home)\/[^/]+/, "~")}>{projectLabel(p, usable)}</option>)}
                  </SelectBox>
                </label>
                <ProjectActionsMenu key={project.id} project={project} {...actions} />
              </Card>
              <ProjectWorkspace history={!!git} key={project.id + project.path} actions={actions} project={project} readOnly={status.readOnly === true} />
            </>
          );
        }}
      </QueryView>
      </div>}
    </OrbitPage>
  );
}
