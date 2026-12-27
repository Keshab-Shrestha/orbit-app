import { MacDefaults } from "../components/settings/MacDefaults";
import { ProjectDefaultsSettings } from "../components/settings/ProjectDefaultsSettings";
import { Link } from "@tanstack/react-router";
import { createFileRoute } from "@tanstack/react-router";
import { BrowserSettingsPanel } from "../components/settings/IntegrationsSettings";

export const Route = createFileRoute("/_chat/settings/browser")({
  component: () => (
    <>
      <MacDefaults kind="agent" />
      <ProjectDefaultsSettings category="agents" />
      <Link className="text-sm underline" to="/orbit/agents">
        Manage agents and reporting lines
      </Link>
      <BrowserSettingsPanel />
    </>
  ),
});
