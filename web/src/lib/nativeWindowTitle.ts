import { useEffect, useSyncExternalStore } from "react";
import { useLocation, useParams } from "@tanstack/react-router";

import { useInbox } from "../orbit/inbox/useInbox";
import { isMiniPath } from "../orbit/mini/miniLogic";
import { ORBIT_PAGES } from "../orbit/orbitPages";
import { resolveThreadRouteRef } from "../threadRoutes";
import { useThreadShell } from "../state/entities";

// ADR-172. The native title bar shows "Orbit · <page>" and "· N need you" when something waits.
const APP_NAME = "Orbit";
const SEPARATOR = " · ";
const CHAT_TITLE_MAX = 40;
const DEBOUNCE_MS = 300;

export function formatWindowTitle(input: { readonly page: string | null; readonly needsYou: number }): string {
  const parts = [APP_NAME];
  if (input.page) parts.push(input.page);
  if (input.needsYou >= 1) parts.push(`${input.needsYou} need you`);
  return parts.join(SEPARATOR);
}

export const cutChatTitle = (title: string): string => {
  const t = title.trim();
  return t.length > CHAT_TITLE_MAX ? `${t.slice(0, CHAT_TITLE_MAX - 1).trimEnd()}…` : t;
};

/** The page part for a path, or null when the page is unknown. A chat uses `chatTitle`. */
export function pageForPath(pathname: string, chatTitle: string | null): string | null {
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "Settings";
  if (pathname === "/welcome") return "Welcome";
  if (pathname === "/pair") return "Pair device";
  if (pathname === "/git") return "Git";
  if (pathname === "/pull-requests") return "Pull requests";
  if (pathname === "/usage") return "Usage";
  const orbit = ORBIT_PAGES.find((p) => pathname === p.path || pathname.startsWith(`${p.path}/`));
  if (orbit) return orbit.label;
  return chatTitle ? cutChatTitle(chatTitle) : null;
}

// One source for the native title and the title strip (ADR-173). The strip reads the string that the hook computed.
let currentTitle: string = APP_NAME;
const titleListeners = new Set<() => void>();
const subscribeToTitle = (listener: () => void) => {
  titleListeners.add(listener);
  return () => void titleListeners.delete(listener);
};
export const useCurrentWindowTitle = (): string => useSyncExternalStore(subscribeToTitle, () => currentTitle, () => APP_NAME);

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

const tauriInvoke = (): Invoke | null => {
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  return typeof internals?.invoke === "function" ? internals.invoke : null;
};

/** Mount once in the main window. Sets document.title and, in the desktop shell, the native title. */
export function useNativeWindowTitle(): void {
  const pathname = useLocation({ select: (l) => l.pathname });
  const params = useParams({ strict: false }) as { environmentId?: string; threadId?: string };
  const shell = useThreadShell(resolveThreadRouteRef(params));
  // ADR-176. The same number as the Home tile: tasks that need you, failed tasks and reply drafts that wait.
  const needsYou = useInbox().counts.attention;
  const title = formatWindowTitle({ page: pageForPath(pathname, shell?.title ?? null), needsYou });
  const mini = isMiniPath(pathname);

  useEffect(() => {
    if (mini || title === currentTitle) return;
    currentTitle = title;
    titleListeners.forEach((listener) => listener());
  }, [title, mini]);

  useEffect(() => {
    if (mini) return;
    const timer = setTimeout(() => {
      document.title = title;
      try {
        // Fails when the permission is missing or the window is not the main one: the title stays as it was.
        void tauriInvoke()?.("plugin:window|set_title", { label: "main", value: title })?.catch(() => {});
      } catch {
        // Never throws, never logs the title.
      }
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [title, mini]);
}
