import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@orbit/client-runtime/state/models";
import type { EnvironmentId } from "@orbit/contracts";
import { Link } from "@tanstack/react-router";
import { SearchIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { shortcutLabelForCommand } from "../keybindings";
import { StatusDot } from "../orbit/ui";
import { useVisibleThreadShells } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { resolveSidebarThreadStatus } from "./Sidebar.logic";
import { HistoryNavigationButton } from "./sidebar/SidebarChrome";
import { isWindowOverlay } from "./WindowTitleStrip";

const WORKING = new Set(["working", "preparing"]);

type CountedThread = Parameters<typeof resolveSidebarThreadStatus>[0] &
  Pick<EnvironmentThreadShell, "environmentId" | "archivedAt" | "deletedAt">;

/** Chats with a run in progress on a connected machine. An offline machine only has its last known state. */
export function countWorking(
  threads: readonly CountedThread[],
  connected: ReadonlySet<EnvironmentId>,
): number {
  return threads.filter(
    (thread) =>
      !thread.archivedAt &&
      !thread.deletedAt &&
      connected.has(thread.environmentId) &&
      WORKING.has(resolveSidebarThreadStatus(thread)),
  ).length;
}

export function WindowTopBarView({ working }: { readonly working: number }) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const status = working > 0 ? `${working} working` : "Idle";
  return (
    <div role="group" aria-label="Window controls" className="orbit-top-bar">
      <div className="flex items-center gap-0.5">
        <HistoryNavigationButton direction="back" onBackdrop={false} />
        <HistoryNavigationButton direction="forward" onBackdrop={false} />
      </div>
      <button type="button" className="orbit-top-bar-search" onClick={() => openCommandPalette()}>
        <SearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">Search or run a command</span>
        {shortcut ? <kbd>{shortcut}</kbd> : null}
      </button>
      <Link to="/orbit/fleet" aria-label={`Open Activity, ${status}`} className="orbit-top-bar-status">
        <StatusDot tone={working > 0 ? "live" : "idle"} label={status} />
      </Link>
    </div>
  );
}

function ConnectedWindowTopBar() {
  const threads = useVisibleThreadShells();
  const { environments } = useEnvironments();
  const connected = new Set(
    environments.filter((e) => e.connection.phase === "connected").map((e) => e.environmentId),
  );
  return <WindowTopBarView working={countWorking(threads, connected)} />;
}

/** Controls over the title strip of the Mac window. The gaps let the strip below take the drag. */
export function WindowTopBar() {
  return isWindowOverlay() ? <ConnectedWindowTopBar /> : null;
}
