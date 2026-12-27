import { createFileRoute } from "@tanstack/react-router";

import { ProjectsSettings } from "../components/settings/ProjectsSettings";
import { SettingsTabContent } from "../components/settings/SettingsTabs";
import { SourceControlSettingsPanel } from "../components/settings/SourceControlSettings";
import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";

const PANELS = {
  projects: ProjectsSettings,
  "source-control": SourceControlSettingsPanel,
  worktrees: WorktreesSettingsPanel,
};

function SettingsProjectsRoute() {
  return <SettingsTabContent section="/settings/projects" panels={PANELS} />;
}

export const Route = createFileRoute("/_chat/settings/projects")({
  component: SettingsProjectsRoute,
});
