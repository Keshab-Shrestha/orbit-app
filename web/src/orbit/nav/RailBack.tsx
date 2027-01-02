import { useAtomValue } from "@effect/atom-react";
import { PanelLeftCloseIcon } from "lucide-react";

import { useSidebar } from "../../components/ui/sidebar";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";

/** The top row of an open list. It closes the list and leaves the page open. */
export function RailBack({ label, className }: { label: string; className?: string }) {
  const { toggleSidebar } = useSidebar();
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "sidebar.toggle",
  );
  return (
    <button
      type="button"
      data-testid="rail-back"
      aria-label={`Collapse ${label} list`}
      title={shortcut ? `Compact sidebar (${shortcut})` : "Compact sidebar"}
      className={cn("orbit-rail-back", className)}
      onClick={toggleSidebar}
    >
      <span className="truncate">{label}</span>
      <PanelLeftCloseIcon aria-hidden />
    </button>
  );
}
