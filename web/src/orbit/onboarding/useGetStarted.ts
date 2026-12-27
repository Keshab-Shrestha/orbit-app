import { isScratchProject } from "@orbit/client-runtime/state/projects";
import { useState } from "react";

import { useScratchProject } from "../../hooks/useScratchProject";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { isFirstChatProviderReady } from "../../providerInstances";
import {
  useAllEnvironmentProjectSnapshotsReady,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useThreadShells,
} from "../../state/entities";
import type { DashboardStats } from "../api";
import { canRestore, firstChatStep, getStartedItems, readDismissed, shouldShow, writeDismissed } from "./getStarted";

/**
 * The Get started state for Home. Providers, projects and threads come from the live client state the window already
 * holds. Agents and facts come from the stats the page already loaded. Nothing is polled.
 */
export function useGetStarted(stats: DashboardStats | null) {
  const providers = useEnvironmentProviders();
  const primary = usePrimaryEnvironmentId();
  const projects = useProjects();
  const projectsReady = useAllEnvironmentProjectSnapshotsReady();
  const threads = useThreadShells();
  const threadsReady = useAllEnvironmentShellsBootstrapped();
  const { scratchWorkspaceRootFor, scratchEnvironmentId, startScratchThread } = useScratchProject();
  const [dismissed, setDismissed] = useState(readDismissed);

  const scratchTarget = scratchEnvironmentId(primary);
  const targetEnvironmentId = scratchTarget ?? primary;
  const targetProviders = targetEnvironmentId === null ? undefined : providers.get(targetEnvironmentId);
  const providerReady = targetProviders === undefined ? null : targetProviders.some(isFirstChatProviderReady);
  const items = getStartedItems({
    providerReady,
    projectCount: projectsReady
      ? projects.filter((p) => !isScratchProject(p, scratchWorkspaceRootFor(p.environmentId))).length
      : null,
    threadCount: threadsReady ? threads.length : null,
    agentCount: stats?.agents ?? null,
    factCount: stats?.memory.facts ?? null,
  });

  const setHidden = (value: boolean) => {
    writeDismissed(value);
    setDismissed(value);
  };
  return {
    items,
    firstChat: firstChatStep(items) !== undefined,
    targetEnvironmentId,
    startChat: scratchTarget === null ? undefined : () => startScratchThread(scratchTarget),
    show: shouldShow(items, dismissed),
    restorable: canRestore(items, dismissed),
    hide: () => setHidden(true),
    restore: () => setHidden(false),
  };
}
