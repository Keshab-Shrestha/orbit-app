import { macDesktop } from "../lib/macDefaults";
import {
  AppWindow,
  Bot,
  Brain,
  FolderGit2,
  HardDriveDownload,
  LayoutDashboard,
  Library,
  Activity,
  type LucideIcon,
  PanelsTopLeft,
  SquareKanban,
  Workflow,
} from "lucide-react";

export type OrbitPageId =
  | "dashboard"
  | "fleet"
  | "agents"
  | "work"
  | "automations"
  | "memory"
  | "projects"
  | "library"
  | "apps"
  | "backup"
  | "workspace";

export interface OrbitPageMeta {
  readonly id: OrbitPageId;
  /** Route path. Must match the file `routes/_chat.orbit.<id>.tsx`. */
  readonly path: `/orbit/${OrbitPageId}`;
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIcon;
}

const page = (
  id: OrbitPageId,
  label: string,
  icon: LucideIcon,
  description: string,
): OrbitPageMeta => ({ id, path: `/orbit/${id}`, label, icon, description });

/** Every Orbit page, in rail order. One source for the routes, the sidebar and the stubs. */
const allPages: ReadonlyArray<OrbitPageMeta> = [
  page(
    "dashboard",
    "Home",
    LayoutDashboard,
    "Follow assignments, review decisions and hear your daily briefing.",
  ),
  page("fleet", "Activity", Activity, "Connected environments, agent activity, and resource status."),
  page("agents", "Agents", Bot, "The team: who they are, what they may touch and how they work."),
  page("work", "Work", SquareKanban, "Tasks across all agents, big goals split between agents, and the inbox of what waits for you."),
  page(
    "automations",
    "Automations",
    Workflow,
    "Workflows you build, and schedules your agents create.",
  ),
  page("workspace", "Workspace", PanelsTopLeft, "Edit files, preview documents and review changes by project."),
  page("memory", "Memory", Brain, "Search memory or select a node to see its connections."),
  page(
    "projects",
    "Projects",
    FolderGit2,
    "Folders Orbit works in, with a chat count and the branch of each.",
  ),
  page("library", "Library", Library, "Skills, plugins and artifacts in one place."),
  page("apps", "Artifacts", AppWindow, "Small pages that an agent builds for you. Each runs in a locked box."),
  page(
    "backup",
    "Local side chat",
    HardDriveDownload,
    "A side chat with a local model. You start it yourself; it does not take over when the main model is down.",
  ),
];

// Keep old task review links resolvable without advertising a Work destination.
export const ORBIT_PAGES = allPages.filter(page => !macDesktop || page.id !== "work");

export function orbitPageMeta(id: OrbitPageId): OrbitPageMeta {
  const meta = allPages.find((candidate) => candidate.id === id);
  if (!meta) throw new Error(`Unknown Orbit page "${id}".`);
  return meta;
}

/** True for any path of an Orbit page, for example "/orbit/agents". */
export function isOrbitPath(pathname: string): boolean {
  return pathname.startsWith("/orbit/");
}
