import { useEffect, useLayoutEffect } from "react";
import { skyPlace } from "../sky/skyPlace";
import "../sky/sky.css";
import { macDesktop } from "../lib/macDefaults";
import { Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";

import { ThreadRouteView } from "../components/ThreadRouteView";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  // Reattaching the Mac engine returns this WebView to the authenticated index.
  // Remember only the visible draft ID, including under Settings or Usage.
  const draftId = shownTarget?.kind === "draft" ? shownTarget.draftId : null;
  useEffect(() => {
    if (!macDesktop || !draftId) return;
    const rememberDraft = () => {
      try {
        sessionStorage.setItem("orbit:reattach-draft", draftId);
      } catch {
        // The draft remains accessible through Conversations.
      }
    };
    window.addEventListener("pagehide", rememberDraft);
    return () => window.removeEventListener("pagehide", rememberDraft);
  }, [draftId]);
  // sky.css moves the planet to its place on this page.
  const place = useLocation({ select: (location) => skyPlace(location.pathname) });
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.sky = place;
    return () => {
      delete dataset.sky;
    };
  }, [place]);
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}
