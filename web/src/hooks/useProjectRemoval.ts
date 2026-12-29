import { scopeProjectRef, scopeThreadRef } from "@orbit/client-runtime/environment";

import { useComposerDraftStore } from "../composerDraftStore";
import { releaseProjectDraftUploads } from "../lib/composerDraftUploads";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import { useThreadShells, waitForProjectRemoval } from "../state/entities";
import { projectEnvironment } from "../state/projects";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { checkProjectAccess, reportProjectFailure } from "./useProjectGroupUpdate";

type RemovableProject = Pick<SidebarProjectGroupMember, "environmentId" | "id" | "title"> & {
  readonly environmentLabel: string | null;
};

/**
 * Deletes one project entry with its chats and drafts. The files on disk stay. The caller asks for
 * confirmation first. Resolves with false after it reported a failure.
 */
export function useProjectRemoval(): (project: RemovableProject) => Promise<boolean> {
  const threads = useThreadShells();
  const deleteProject = useOrchestrationCommand(projectEnvironment.delete, {
    reportFailure: false,
  });
  return async (project) => {
    if (checkProjectAccess([project], "Failed to remove project")) return false;
    const result = await deleteProject({
      environmentId: project.environmentId,
      input: { projectId: project.id, force: true },
    });
    if (result._tag === "Failure") {
      reportProjectFailure(`Failed to remove "${project.title}"`, result);
      return false;
    }
    const ref = scopeProjectRef(project.environmentId, project.id);
    await waitForProjectRemoval(ref);
    releaseProjectDraftUploads(
      ref,
      threads
        .filter(
          (thread) =>
            thread.environmentId === project.environmentId && thread.projectId === project.id,
        )
        .map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
    );
    const drafts = useComposerDraftStore.getState();
    const draft = drafts.getDraftThreadByProjectRef(ref);
    if (draft) drafts.clearDraftThread(draft.draftId);
    drafts.clearProjectDraftThreadId(ref);
    return true;
  };
}
