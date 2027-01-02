import { portableDesktop } from "../lib/macDefaults";
import { createFileRoute } from "@tanstack/react-router";
import { AdvancedContent } from "../components/settings/CategoryLayout";
import { ArchivedThreadsPanel } from "../components/settings/ArchivedThreadsPanel";
import { ApprovalSettings } from "../components/settings/SettingsPanels";
import { StorageCleanupSections } from "../components/settings/StorageSettings";
import { ComputerSettingsPanel } from "../orbit/computer/ComputerSettingsPanel";
import { SecretsSettingsPanel } from "../components/settings/SecretsSettings";
import { isSecretsFeatureEnabled } from "../env";

function PrivacySettings() {
  return <>
    <ApprovalSettings/>
    {!portableDesktop && <section data-setting-panel="computer" tabIndex={-1}><ComputerSettingsPanel/></section>}
    <section data-setting-panel="archived" tabIndex={-1}><ArchivedThreadsPanel/></section>
    <AdvancedContent>
      {isSecretsFeatureEnabled && <section data-setting-panel="secrets" tabIndex={-1}><SecretsSettingsPanel/></section>}
      <StorageCleanupSections/>
    </AdvancedContent>
  </>;
}
export const Route = createFileRoute("/_chat/settings/maintenance")({component:PrivacySettings});
