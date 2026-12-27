import { createFileRoute } from "@tanstack/react-router";

import { KeybindingsSettingsPanel } from "../components/settings/KeybindingsSettings";
import { SettingsTabContent } from "../components/settings/SettingsTabs";
import { SnapShotSettings } from "../components/settings/SnapShotSettings";

const PANELS = { keybindings: KeybindingsSettingsPanel, capture: SnapShotSettings };

function SettingsKeybindingsRoute() {
  return <SettingsTabContent section="/settings/keybindings" panels={PANELS} />;
}

export const Route = createFileRoute("/_chat/settings/keybindings")({
  component: SettingsKeybindingsRoute,
});
