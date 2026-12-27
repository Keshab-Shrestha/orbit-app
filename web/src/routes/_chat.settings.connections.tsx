import { createFileRoute } from "@tanstack/react-router";

import { ConnectionsSettings } from "../components/settings/ConnectionsSettings";
import { ChannelsSettingsPanel } from "../components/settings/ChannelsSettingsPanel";
import { DevicesSettingsPanel } from "../components/settings/IntegrationsSettings";
import { AdvancedContent } from "../components/settings/CategoryLayout";

function SettingsConnectionsRoute() {
  return <>
    <section data-setting-panel="access" tabIndex={-1}><ConnectionsSettings view="access"/></section>
    <section data-setting-panel="devices" tabIndex={-1}><DevicesSettingsPanel/></section>
    <section data-setting-panel="channels" tabIndex={-1}><ChannelsSettingsPanel/></section>
    <AdvancedContent>
      <section data-setting-panel="environments" tabIndex={-1}><ConnectionsSettings view="environments"/></section>
    </AdvancedContent>
  </>;
}

export const Route = createFileRoute("/_chat/settings/connections")({
  component: SettingsConnectionsRoute,
});
