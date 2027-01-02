import { computerName } from "../../lib/macDefaults";
import { findProjectByPath, planProjectRemoval } from "@orbit/client-runtime/state/projects";
import { settlePromise } from "@orbit/client-runtime/state/runtime";
import { EllipsisIcon, FolderInputIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { useProjectRemoval } from "../../hooks/useProjectRemoval";
import { pickFolderNatively } from "../../lib/pickFolderNatively";
import { readLocalApi } from "../../localApi";
import { useProjects, useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { projectEnvironment } from "../../state/projects";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { Project } from "../api";
import { EmptyState } from "../ui";

export interface ProjectActionsProps {
  readonly project: Project;
  /** The folder of the project changed. */
  readonly onMoved: () => void;
  readonly onRemoved: () => void;
}

const fail = (title: string, description: string) =>
  toastManager.add(stackedThreadToast({ type: "error", title, description }));

function useProjectActions({ project, onMoved, onRemoved }: ProjectActionsProps) {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter((entry) => entry.environmentId === environmentId);
  const threads = useThreadShells();
  const removeProject = useProjectRemoval();
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const [busy, setBusy] = useState(false);
  const entry = projects.find(({ id }) => id === project.id);

  const move = async () => {
    if (!entry) return;
    const picked = await pickFolderNatively().catch(() => undefined);
    if (picked === undefined)
      return fail("Failed to open the folder dialog", `Open Orbit on this ${computerName} and try again.`);
    if (picked === null) return;
    const other = findProjectByPath(projects, picked);
    if (other?.id === entry.id) return;
    if (other)
      return fail(
        "This folder is already a project",
        `"${other.title}" uses ${picked}. Remove the old project if you do not need its chats.`,
      );
    const result = await updateProject({
      environmentId: entry.environmentId,
      input: { projectId: entry.id, workspaceRoot: picked },
    });
    if (result._tag === "Failure") return reportProjectFailure("Failed to change the folder", result);
    onMoved();
  };

  const remove = async () => {
    const api = readLocalApi();
    if (!entry || !api) return;
    const { confirmationMessage } = planProjectRemoval({
      members: [entry],
      groupMemberCount: 1,
      hasOtherMembers: false,
      displayName: entry.title,
      threads,
      unloadedThreadCount: readUnloadedThreadCount([entry], threads),
    });
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(confirmationMessage, { variant: "destructive" }),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    if (await removeProject({ ...entry, environmentLabel: null })) onRemoved();
  };

  const run = (action: () => Promise<unknown>) => () => {
    setBusy(true);
    void settlePromise(action).then(() => setBusy(false));
  };
  return { disabled: busy || !entry, move: run(move), remove: run(remove) };
}

/** The menu of the open project in the Workspace. */
export function ProjectActionsMenu(props: ProjectActionsProps) {
  const { disabled, move, remove } = useProjectActions(props);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button size="icon-sm" variant="ghost" disabled={disabled} aria-label="Project options" />
        }
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem onClick={move}>
          <FolderInputIcon aria-hidden />
          Change folder…
        </MenuItem>
        <MenuItem variant="destructive" onClick={remove}>
          <Trash2Icon aria-hidden />
          Remove project…
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

/** The same two actions as plain buttons, for a menu that holds more. */
export function ProjectActionButtons(props: ProjectActionsProps) {
  const { disabled, move, remove } = useProjectActions(props);
  return (
    <>
      <button type="button" disabled={disabled} onClick={move}><FolderInputIcon size={14} aria-hidden />Change folder…</button>
      <button type="button" disabled={disabled} data-danger onClick={remove}><Trash2Icon size={14} aria-hidden />Remove project…</button>
    </>
  );
}

/** Shown in place of the files when the folder of a project moved or is gone. */
export function MissingProjectFolder(props: ProjectActionsProps) {
  const { disabled, move, remove } = useProjectActions(props);
  return (
    <div role="alert">
      <EmptyState
        title="Workspace folder missing"
        description={`Orbit cannot find ${props.project.path}. If you moved the folder, choose its new location. The chats stay with the project.`}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="orbit" disabled={disabled} onClick={move}>
              Choose new location
            </Button>
            <Button size="orbit" variant="destructive-outline" disabled={disabled} onClick={remove}>
              Remove project
            </Button>
          </div>
        }
      />
    </div>
  );
}
