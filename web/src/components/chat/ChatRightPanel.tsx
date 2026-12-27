import { use, useLayoutEffect } from "react";
import { MacPanelBudget } from "./macPanelBudget";
import type { ScopedThreadRef } from "@orbit/contracts";

import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useTeamActivity } from "./TeamActivity";
import { RightPanelSheet } from "../RightPanelSheet";
import { RightPanelTabs, type RightPanelTabsProps } from "../RightPanelTabs";

type ChatRightPanelProps = Omit<RightPanelTabsProps, "mode" | "inlineSize" | "maximized"> & {
  readonly roomThread: ScopedThreadRef | null;
  readonly sheet: boolean;
  readonly maximized: boolean;
  readonly workspaceLayoutElement: HTMLElement | null;
  readonly widthStorageKey: string;
  readonly sheetAnimationDurationMs: number;
  readonly onCloseSheet: () => void;
};

/**
 * The right panel, inline beside the chat column or as a sheet on narrow
 * layouts. Its width follows a resize drag every frame, so the width state
 * lives here rather than in ChatView.
 */
export function ChatRightPanel(props: ChatRightPanelProps) {
  const {
    sheet,
    roomThread,
    workspaceLayoutElement,
    widthStorageKey,
    sheetAnimationDurationMs,
    onCloseSheet,
    maximized,
    layoutControls,
    ...tabs
  } = props;
  const reserve = use(MacPanelBudget);
  const inlineSize = usePreviewPanelInlineSize({
    container: workspaceLayoutElement,
    defaultWidth: reserve ? 390 : undefined,
    readingWidth: reserve ? 480 : 360,
    widthStorageKey,
  });
  useLayoutEffect(() => {
    if (!reserve || !tabs.open) return;
    reserve({width: maximized ? window.innerWidth : inlineSize.width, dismiss: onCloseSheet});
    return () => reserve(null);
  }, [reserve, tabs.open, maximized, inlineSize.width, onCloseSheet]);
  const panelProps = { ...tabs, mode: sheet ? "sheet" as const : "inline" as const, inlineSize,
    ...(sheet ? { layoutControls } : { maximized }),
  };
  const team = useTeamActivity();
  const panel = <RightPanelTabs {...panelProps} onAddRoom={roomThread && (team?.rows.length || team?.earlier?.length) ? tabs.onAddRoom : undefined} />;
  if (!sheet) return panel;
  return (
    <RightPanelSheet
      animationDurationMs={sheetAnimationDurationMs}
      open={tabs.open === true}
      onClose={onCloseSheet}
    >
      {panel}
    </RightPanelSheet>
  );
}
