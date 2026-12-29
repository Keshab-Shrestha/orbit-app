import { useVoiceActions } from "../voice/voiceActions";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import { ProjectId } from "@orbit/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { NewGoalDialog } from "../helpers/NewGoalDialog";
import { useOrbitApi, useOrbitQuery, type OrbitApi } from "../api";

import { AddProject } from "../overview/AddProject";
import { ProjectActionsMenu } from "../overview/ProjectActions";
import {IssueButton} from "../overview/ProjectIssues";
import { ProjectDetail } from "../overview/ProjectDetail";
import { QueryView } from "../overview/controls";
import { Button } from "../../components/ui/button";
import { writeWorkspaceChoice } from "../overview/workspaceChoice";
import { ProjectGrid } from "../../sky/ProjectGrid";
import "../../sky/workspace.css";



const loadProjects = (api: OrbitApi) => api.projects.list();

export function ProjectsPage() {
  const api = useOrbitApi();
  const startThread = useNewThreadHandler();
  const environmentId = usePrimaryEnvironmentId();
  const checkouts = useProjects();
  const [goalOpen, setGoalOpen] = useState(false);
  const navigate = useNavigate();
  const query = useOrbitQuery(["projects"], loadProjects);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const now = new Date();
  const available = (query.data ?? []).filter(project => showArchived || !project.archived);
  useVoiceActions([
    { phrases: ["list projects"], run: () => available.map(project => project.name).join(", ") || "No projects loaded." },
    { phrases: ["back to projects"], run: () => { setOpenId(null); return "Projects"; } },
    ...available.map(project => ({
      phrases: ["open project " + project.name, "show project " + project.name],
      run: () => { setOpenId(project.id); return project.name; },
    })),
  ]);

  const openFiles = (id: string) => {
    writeWorkspaceChoice(id);
    void navigate({ to: "/orbit/workspace" });
  };

  return (
    <div className="flex flex-col gap-4">
      <QueryView query={query} what="projects">
        {(projects) => {
          const current = projects.find((project) => project.id === openId) ?? null;
          if (current) {
            const checkout = checkouts.find((project) => project.environmentId === environmentId && project.id === current.id && project.workspaceRoot === current.path);
            const start = (prompt?: string) => {
              if (!checkout || current.archived || current.missing) return;
              setGoalOpen(false);
              void startThread(scopeProjectRef(checkout.environmentId, ProjectId.make(current.id)), {
                envMode: "local", worktreePath: null, branch: null, startFromOrigin: false,
                ...(prompt === undefined ? {} : { prompt }),
              });
            };
            return (
              <>
                <div className="flex"><IssueButton project={current}/></div>
                <ProjectDetail
                  project={current}
                  now={now}
                  onBack={() => setOpenId(null)}
                  onRename={(name) => api.projects.update(current.id, { name })}
                  onArchive={(archived) => api.projects.update(current.id, { archived })}
                  onSources={(sources) => api.projects.update(current.id, { sources })}
                  options={<ProjectActionsMenu project={current} onMoved={query.reload} onRemoved={() => { setOpenId(null); query.reload(); }} />}
                  {...(checkout ? { onChat: () => start(), onGoal: () => setGoalOpen(true) } : {})}
                  onOpenWorkspace={() => openFiles(current.id)}
                />
                <NewGoalDialog open={goalOpen} onClose={() => setGoalOpen(false)} onStart={start} />
              </>
            );
          }
          const live = projects.filter((project) => !project.archived);
          const archived = projects.length - live.length;
          const shown = showArchived ? projects : live;
          const archive = archived > 0 ? (
            <Button size="orbit" variant="outline" aria-pressed={showArchived} onClick={() => setShowArchived((on) => !on)}>
              {showArchived ? "Hide archived" : `Show archived (${archived})`}
            </Button>
          ) : null;
          const add = <AddProject onAdd={(input) => api.projects.create({ name: input.name, path: input.path })} />;
          return (
            <ProjectGrid projects={shown} now={now} onDetails={setOpenId} onFiles={openFiles} filter={archive}
              menu={(project) => <ProjectActionsMenu project={project} onMoved={query.reload} onRemoved={query.reload} />}>
              {add}
            </ProjectGrid>
          );
        }}
      </QueryView>
    </div>
  );
}
