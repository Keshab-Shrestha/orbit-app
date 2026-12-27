import { useAtomValue } from "@effect/atom-react";
import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";

import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { Button } from "../ui/button";
import { useSidebar, useSidebarVisibility } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { chatPaneToggleLabel } from "./paneToggleLabel";

/**
 * Hides or shows the chats pane from its own header. It uses the same state as the Chats rail icon
 * (`toggleSidebar`, saved as `chat_thread_sidebar_open`), so both stay in sync (ADR-020).
 */
export function ChatPaneToggle() {
  const { toggleSidebar } = useSidebar();
  const paneOpen = useSidebarVisibility();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const label = chatPaneToggleLabel(paneOpen, shortcutLabelForCommand(keybindings, "sidebar.toggle"));
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            data-testid="chat-pane-toggle"
            aria-label={label}
            aria-expanded={paneOpen}
            className="size-7! shrink-0 [-webkit-app-region:no-drag] max-md:hidden"
            onClick={toggleSidebar}
          />
        }
      >
        {paneOpen ? (
          <PanelLeftCloseIcon aria-hidden="true" className="size-4" />
        ) : (
          <PanelLeftOpenIcon aria-hidden="true" className="size-4" />
        )}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}
