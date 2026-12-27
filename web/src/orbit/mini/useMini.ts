import { instantCommand } from "../computer/instant";
import { quickChat, quickChats } from "./quickChat";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useReducer, useSyncExternalStore } from "react";

import { useProjects, useQuietThreadShells, useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  canSubmitQuick,
  miniStatus,
  QUICK_INITIAL,
  quickErrorText,
  quickReduce,
} from "./miniLogic";
import {
  PANEL_POLL_HIDDEN_MS,
  PANEL_POLL_VISIBLE_MS,
  panelSecondary,
  panelSections,
  panelTelegram,
} from "./panelLogic";

// ADR-107, changed by ADR-108. The hooks of the panel and the floating bar. They read what the app already reads and add no polling of threads.

function subscribeToResize(onChange: () => void) {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/** The height of the window. Rust sets it, so this is how the page knows if it is collapsed. */
export function useViewportHeight(): number {
  return useSyncExternalStore(
    subscribeToResize,
    () => window.innerHeight,
    () => 0,
  );
}

function subscribeToVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

export function usePageVisible(): boolean {
  return useSyncExternalStore(
    subscribeToVisibility,
    () => document.visibilityState === "visible",
    () => true,
  );
}

/** The counts, the three sections and the Telegram row. The status of the bot is read every 5 s while the page shows, every 30 s while it is hidden. */
export function useMiniData() {
  const router = useRouter();
  const environmentId = usePrimaryEnvironmentId();
  const visible = usePageVisible();
  const shells = useQuietThreadShells();
  const projects = useProjects();
  const telegram = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.telegramStatus({ environmentId, input: {} }),
  );
  const { refresh } = telegram;
  const polling = environmentId !== null;
  const delay = visible ? PANEL_POLL_VISIBLE_MS : PANEL_POLL_HIDDEN_MS;

  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(refresh, delay);
    return () => clearInterval(timer);
  }, [polling, delay, refresh]);

  const status = miniStatus(shells, telegram.data);
  const projectTitles = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  // The same route builder as the sidebar: the `/$environmentId/$threadId` route.
  const sections = panelSections(
    shells,
    (thread) =>
      router.buildLocation({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
      }).pathname,
    (thread) =>
      panelSecondary(
        projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
        thread.modelSelection.model,
      ),
  );
  return { status, sections, telegram: panelTelegram(telegram.data) };
}

/** The quick message: continue the most recent dedicated conversation. */
export function useQuickMessage() {
  const [state, dispatch] = useReducer(quickReduce, QUICK_INITIAL);
  const environmentId = usePrimaryEnvironmentId();
  const recent = quickChats(useThreadShells(), environmentId).find(t => t.worktreePath === null);
  const [fresh, setFresh] = useReducer((_: boolean, next: boolean) => next, false);
  const submit = () => {
    if (!canSubmitQuick(state)) return;
    const text = state.text.trim();
    dispatch({ type: "submit" });
    const direct = navigator.userActivation?.isActive ? instantCommand(text) : Promise.resolve(null);
    void direct.then(async (receipt) => {
      if (receipt === null) {
        await quickChat(environmentId, { text, fresh, expected: recent?.id ?? null });
        setFresh(false);
      }
      dispatch({type:"done", receipt:receipt ?? undefined});
    }).catch((error:unknown) => dispatch({type:"fail",message:quickErrorText(error)}));
  };

  return {
    state,
    fresh,
    environmentId,
    recent,
    title: recent?.title,
    toggleFresh: () => setFresh(!fresh),
    setText: (text: string) => dispatch({ type: "edit", text }),
    submit,
  };
}
