import { getClientSettings } from "../hooks/useSettings";
import { toastManager } from "./ui/toast";
import { WorkBeam } from "../motion/OrbitMotion";
import { runOutcomeText } from "@orbit/client-runtime/state/thread-activity-announcement";
import { scopeThreadRef, scopedThreadKey } from "@orbit/client-runtime/environment";
import { effectiveSnoozed } from "@orbit/client-runtime/state/thread-settled";
import { isListedThreadLineage } from "@orbit/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";

import { useComposerDraftStore } from "../composerDraftStore";
import { createLiveRegion } from "../hooks/useLiveRegion";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { environmentThreadShells } from "../state/threads";
import { resolveActiveThreadRouteRef, resolveThreadRouteTarget } from "../threadRoutes";
import {
  type BackgroundThreadMemory,
  type BackgroundThreadSnapshot,
  nextBackgroundThreadAnnouncement,
  resolveBackgroundThreadRequest,
} from "./backgroundThreadAnnouncement";

const backgroundThreadLiveRegion = createLiveRegion();
const attachBackgroundThreadRegion = backgroundThreadLiveRegion.attach;

function readOpenThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

/** Speaks status changes for threads other than the open one, for the life of the app. */
export function startBackgroundThreadAnnouncements(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  let running = new Map<string, string>();
  const notices = new Map<string, string>();
  let memory: BackgroundThreadMemory = new Map();
  let openThreadKey = readOpenThreadKey(router);

  const update = () => {
    const threads = registry.get(environmentThreadShells.quietThreadShellsAtom);
    const liveEnvironmentIds = registry.get(liveShellEnvironmentIdsAtom);
    const now = new Date().toISOString();
    const snapshots: BackgroundThreadSnapshot[] = [];
    for (const thread of threads) {
      // Subagents and side chats have no row of their own; their requests surface on the parent.
      if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
      if (!liveEnvironmentIds.has(thread.environmentId)) continue;
      snapshots.push({
        key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        title: thread.title,
        ...resolveBackgroundThreadRequest(thread),
        runId: thread.latestRun?.runId ?? null,
        runStatus: thread.latestRun?.status ?? null,
        activeRunId: thread.runtime?.activeRunId ?? null,
        snoozed: effectiveSnoozed(thread, { now }),
      });
    }
    const next = nextBackgroundThreadAnnouncement(memory, snapshots, openThreadKey);
    // A silent baseline also covers reconnects. Only the background transition
    // gets a visual receipt, leaving the open conversation to its inline row.
    const active = new Map<string, string>();
    for (const thread of snapshots) {
      const id = thread.activeRunId ?? (thread.runStatus === "running" ? thread.runId : null);
      if (id && !thread.request) active.set(thread.key, id);
      const before = memory.get(thread.key);
      const eligible = before && thread.key !== openThreadKey && !thread.snoozed;
      const prior = notices.get(thread.key);
      if (prior && (!eligible || active.get(thread.key) !== running.get(thread.key))) {
        toastManager.close(prior);
        notices.delete(thread.key);
      }
      if (!eligible || !getClientSettings().inAppNotificationsEnabled) continue;
      if (id && !thread.request && running.get(thread.key) !== id) {
        const key = thread.key;
        const notice = toastManager.add({
          type: "loading",
          title: <WorkBeam>Working · {thread.title}</WorkBeam>,
          timeout: 4000,
        });
        notices.set(key, notice);
      }
      // The notification coordinator owns completion and failure, including the
      // action to open the thread. Keep the live region independent of toast settings.
      if (thread.runStatus === "completed" || thread.runStatus === "failed") continue;
      const outcome = runOutcomeText(thread.runStatus);
      if (outcome && thread.runId !== before.settledRunId && (!id || id === thread.runId)) {
        toastManager.add({
          type: "info",
          title: outcome + " · " + thread.title,
          timeout: 5000,
        });
      }
    }
    for (const [key, notice] of notices) {
      if (!active.has(key)) {
        toastManager.close(notice);
        notices.delete(key);
      }
    }
    running = active;
    memory = next.memory;
    if (next.announcement !== null) backgroundThreadLiveRegion.announce(next.announcement);
  };

  // The draft store changes on every keystroke; only a new open thread matters here.
  const updateOpenThread = () => {
    const next = readOpenThreadKey(router);
    if (next === openThreadKey) return;
    openThreadKey = next;
    update();
  };

  const unsubscribes = [
    registry.subscribe(environmentThreadShells.quietThreadShellsAtom, update),
    registry.subscribe(liveShellEnvironmentIdsAtom, update),
    router.subscribe("onResolved", updateOpenThread),
    useComposerDraftStore.subscribe(updateOpenThread),
  ];
  update();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/**
 * The region the background announcements are spoken through. It lives outside
 * the sidebar because a collapsed sidebar is inert, which silences its rows.
 */
export function BackgroundThreadAnnouncer() {
  // No role="status": Orca 50 maps it to a status bar in Chromium and drops its updates.
  return <div ref={attachBackgroundThreadRegion} aria-live="polite" className="sr-only" />;
}
