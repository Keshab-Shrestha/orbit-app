import { AdvancedContent } from "../components/settings/CategoryLayout";
import {DiagnosticsSettingsPanel} from "../components/settings/DiagnosticsSettings";
import { createFileRoute } from "@tanstack/react-router";
import { AboutSettingsPanel } from "../components/settings/SettingsPanels";

export const Route = createFileRoute("/_chat/settings/about")({ component: () => <><AboutSettingsPanel/><AdvancedContent>
<section tabIndex={-1} data-setting-panel="diagnostics" id="diagnostics"><DiagnosticsSettingsPanel/></section>
</AdvancedContent></> });
