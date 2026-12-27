import { macDesktop } from "../lib/macDefaults";
import { createFileRoute } from "@tanstack/react-router";

import { AdvancedContent } from "../components/settings/CategoryLayout";
import { LabsSettingsPanel } from "../components/settings/LabsSettingsPanel";
import { GeneralSettingsPanel, MaintenanceSettingsPanel, ThreadsSettingsPanel } from "../components/settings/SettingsPanels";

function SettingsGeneralRoute() {
  return <><GeneralSettingsPanel/>{macDesktop && <ThreadsSettingsPanel behavior/>}<AdvancedContent>
  <MaintenanceSettingsPanel/><section data-setting-panel="labs" tabIndex={-1}><LabsSettingsPanel/></section>
  </AdvancedContent></>;
}

export const Route = createFileRoute("/_chat/settings/general")({
  component: SettingsGeneralRoute,
});
