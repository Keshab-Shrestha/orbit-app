import { portableDesktop } from "../../lib/macDefaults";
import { useLocation } from "@tanstack/react-router";
import { msg } from "gt-react";
import {
  ActivityIcon,
  ArchiveIcon,
  BotIcon,
  CameraIcon,
  FlaskConicalIcon,
  FolderIcon,
  GitBranchIcon,
  GitCompareIcon,
  GitForkIcon,
  HardDriveIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  MonitorIcon,
  RadioIcon,
  ServerIcon,
  ShareIcon,
  SmartphoneIcon,
  SunMoonIcon,
  WrenchIcon,
} from "lucide-react";
import type { ComponentType } from "react";

/** The settings sections (ADR-016). Some have tabs; the `tab` search value picks one. */
export type SettingsPath =
  | "/settings/general"
  | "/settings/appearance"
  | "/settings/keybindings"
  | "/settings/voice"
  | "/settings/providers"
  | "/settings/browser"
  | "/settings/projects"
  | "/settings/connections"
  | "/settings/secrets"
  | "/settings/maintenance"
  | "/settings/about";

export interface SettingsTabDefinition {
  readonly id: string;
  readonly label: string;
  /**
   * The key of the page this tab replaced. Scope rules (device-only pages, one-environment
   * pages) and the saved tab links use it. `/settings/local-backup`, `/settings/computer` and `/settings/channels` are new and have no old route.
   */
  readonly page: string;
  /** Shown beside the label in the tab bar. Required, so a new tab cannot ship without one. */
  readonly icon: ComponentType<{ className?: string }>;
}

/** The first tab of a section is its default. */
export const SETTINGS_TABS: Readonly<
  Partial<Record<SettingsPath, ReadonlyArray<SettingsTabDefinition>>>
> = {
  "/settings/appearance": [
    { id: "look", label: msg("Look"), page: "/settings/appearance", icon: SunMoonIcon },
    { id: "chat", label: msg("Chat"), page: "/settings/chat", icon: MessageSquareIcon },
    { id: "diffs", label: msg("Diffs & pull requests"), page: "/settings/diffs", icon: GitCompareIcon },
    { id: "threads", label: msg("Threads"), page: "/settings/threads", icon: MessagesSquareIcon },
  ],
  "/settings/keybindings": [
    { id: "keybindings", label: msg("Keybindings"), page: "/settings/keybindings", icon: KeyboardIcon },
    { id: "capture", label: msg("Capture"), page: "/settings/snap-shot", icon: CameraIcon },
  ],
  "/settings/providers": [
    { id: "providers", label: msg("Providers"), page: "/settings/providers", icon: BotIcon },
    { id: "backup", label: msg("Local side chat"), page: "/settings/local-backup", icon: HardDriveIcon },
  ],
  "/settings/projects": [
    { id: "projects", label: msg("Projects"), page: "/settings/projects", icon: FolderIcon },
    { id: "source-control", label: msg("Source control"), page: "/settings/source-control", icon: GitBranchIcon },
    { id: "worktrees", label: msg("Worktrees"), page: "/settings/worktrees", icon: GitForkIcon },
  ],
  "/settings/connections": [
    { id: "access", label: msg("Sharing & access"), page: "/settings/access", icon: ShareIcon },
    { id: "environments", label: msg("Environments"), page: "/settings/connections", icon: ServerIcon },
    { id: "channels", label: msg("Channels"), page: "/settings/channels", icon: RadioIcon },
    { id: "devices", label: msg("Devices"), page: "/settings/devices", icon: SmartphoneIcon },
  ],
  "/settings/general": [
    {id:"general",label:msg("General"),page:"/settings/general",icon:WrenchIcon},
    { id: "labs", label: msg("Labs"), page: "/settings/labs", icon: FlaskConicalIcon },
  ],
  "/settings/about": [
    {id:"about",label:msg("About"),page:"/settings/about",icon:WrenchIcon},
    { id: "diagnostics", label: msg("Diagnostics"), page: "/settings/diagnostics", icon: ActivityIcon },
  ],
  "/settings/maintenance": [
    { id: "maintenance", label: msg("Maintenance"), page: "/settings/maintenance", icon: WrenchIcon },
    // Computer control uses the accessibility service of macOS.
    ...(portableDesktop ? [] : [{ id: "computer", label: msg("Computer"), page: "/settings/computer", icon: MonitorIcon } as const]),
    { id:"secrets",label:msg("Secrets"),page:"/settings/secrets",icon:KeyRoundIcon},
    { id: "archived", label: msg("Archive"), page: "/settings/archived", icon: ArchiveIcon },
  ],
};

/** Old section paths. Each redirects to the section and tab that now holds it. */
export const LEGACY_SETTINGS_PAGES: Readonly<
  Record<string, { readonly to: SettingsPath; readonly tab?: string }>
> = {
  "/settings/chat": { to: "/settings/appearance", tab: "chat" },
  "/settings/diffs": { to: "/settings/appearance", tab: "diffs" },
  "/settings/threads": { to: "/settings/appearance", tab: "threads" },
  "/settings/snap-shot": { to: "/settings/keybindings", tab: "capture" },
  "/settings/source-control": { to: "/settings/projects", tab: "source-control" },
  "/settings/worktrees": { to: "/settings/projects", tab: "worktrees" },
  "/settings/devices": { to: "/settings/connections", tab: "devices" },
  "/settings/access": { to: "/settings/connections", tab: "access" },
  "/settings/diagnostics": { to: "/settings/about", tab: "diagnostics" },
  "/settings/labs": { to: "/settings/general", tab: "labs" },
  "/settings/archived": { to: "/settings/maintenance", tab: "archived" },
  "/settings/beta": { to: "/settings/general", tab: "labs" },
  "/settings/storage": { to: "/settings/maintenance", tab: "advanced" },
  "/settings/integrations": { to: "/settings/browser" },
};

/** The tab to show: the `tab` value when it names a tab of the section, else the first tab. */
export function resolveSettingsTab(section: string, value: unknown): string | undefined {
  const tabs = SETTINGS_TABS[section as SettingsPath];
  if (!tabs) return undefined;
  return (tabs.find((tab) => tab.id === value) ?? tabs[0])?.id;
}

/** The key of the page on screen: the old path of the tab, or the section path when it has no tabs. */
export function settingsPageKey(pathname: string, tabValue: unknown): string {
  const tabs = SETTINGS_TABS[pathname as SettingsPath];
  if (!tabs) return pathname;
  const id = resolveSettingsTab(pathname, tabValue);
  return tabs.find((tab) => tab.id === id)?.page ?? pathname;
}

function readTab(search: unknown): unknown {
  return (search as { tab?: unknown } | undefined)?.tab;
}

export function useSettingsTab(section: SettingsPath): string {
  const value = useLocation({ select: (location) => readTab(location.search) });
  return resolveSettingsTab(section, value) ?? "";
}

export function useSettingsPageKey(): string {
  const pathname = useLocation({ select: (location) => location.pathname });
  const tab = useLocation({ select: (location) => readTab(location.search) });
  return settingsPageKey(pathname, tab);
}
