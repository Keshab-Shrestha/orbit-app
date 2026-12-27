import { createFileRoute } from "@tanstack/react-router";

import { AppearanceSettingsPanel } from "../components/settings/AppearanceSettingsPanel";
import {
  ChatSettingsPanel,
  DiffsSettingsPanel,
  ThreadsSettingsPanel,
} from "../components/settings/SettingsPanels";
import { SettingsTabContent } from "../components/settings/SettingsTabs";

const PANELS = {
  look: AppearanceSettingsPanel,
  chat: ChatSettingsPanel,
  diffs: DiffsSettingsPanel,
  threads: ThreadsSettingsPanel,
};

function SettingsAppearanceRoute() {
  return <SettingsTabContent section="/settings/appearance" panels={PANELS} />;
}

export const Route = createFileRoute("/_chat/settings/appearance")({
  component: SettingsAppearanceRoute,
});
