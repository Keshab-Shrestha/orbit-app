import { scopeProjectRef } from "@orbit/client-runtime/environment";
import { findProjectByPath, inferProjectTitleFromPath } from "@orbit/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@orbit/client-runtime/state/runtime";

import { openCommandPalette } from "../commandPaletteBus";
import { askForManager } from "../orbit/bots/ManagerPanels";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { newProjectId } from "../lib/utils";
import { pickFolderNatively } from "../lib/pickFolderNatively";
import { useProjects } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { reportProjectFailure } from "./useProjectGroupUpdate";
import { useHandleNewThread } from "./useHandleNewThread";
import { useStableCallback } from "./useStableCallback";

// ADR-139. "Add project" in a chat: pick a folder with the system dialog, add it as a project, open a new chat in it.
// The command palette stays as the fallback for a path typed by hand.

/** `added`: a chat is open in the folder. `cancelled`: the owner pressed Cancel. `unavailable`: no dialog, so the caller opens the palette. */
export type AddFromFolderResult = "added" | "cancelled" | "unavailable";

const fail = (title: string, description: string) =>
  toastManager.add(stackedThreadToast({ type: "error", title, description }));

export function useAddProjectFromFolder(): () => Promise<AddFromFolderResult> {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects();
  const { handleNewThread } = useHandleNewThread();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, { label: "project unarchive" });

  return useStableCallback(async () => {
    if (environmentId === null) return "unavailable";
    const picked = await pickFolderNatively().catch(() => undefined);
    if (picked === undefined) return "unavailable";
    if (picked === null) return "cancelled";

    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === environmentId),
      picked,
    );
    if (existing) {
      // The folder is a project already. An archived one comes back.
      if (existing.archivedAt != null) {
        void updateProject({ environmentId, input: { projectId: existing.id, archived: false } }).then((result) =>
          reportProjectFailure("Failed to unarchive project", result),
        );
      }
      const opened = await settlePromise(() => handleNewThread(scopeProjectRef(environmentId, existing.id)));
      if (opened._tag === "Failure") {
        const error = squashAtomCommandFailure(opened);
        fail("Failed to open project", error instanceof Error ? error.message : "An error occurred.");
        return "cancelled";
      }
      return "added";
    }

    const projectId = newProjectId();
    const created = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(picked),
        workspaceRoot: picked,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    if (created._tag === "Failure") {
      if (!isAtomCommandInterrupted(created)) {
        const error = squashAtomCommandFailure(created);
        fail("Failed to add project", error instanceof Error ? error.message : "An error occurred.");
      }
      return "cancelled";
    }
    const opened = await settlePromise(() => handleNewThread(scopeProjectRef(environmentId, projectId)));
    if (opened._tag === "Failure") {
      const error = squashAtomCommandFailure(opened);
      fail("Failed to open project", error instanceof Error ? error.message : "An error occurred.");
      return "cancelled";
    }
    askForManager(projectId);
    return "added";
  });
}

/** What the "Add project" buttons of a chat do: the folder dialog, and the palette (a typed path) when there is no dialog. */
export function useAddProject(): () => void {
  const addFromFolder = useAddProjectFromFolder();
  return useStableCallback(() => {
    void addFromFolder().then((result) => {
      if (result === "unavailable") openCommandPalette({ open: "add-project" });
    });
  });
}
