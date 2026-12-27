import { usePrimaryEnvironmentId } from "../../state/environments";
import { SettingsPageContainer } from "./settingsLayout";
import { TelegramInboxCard } from "./TelegramInboxCard";

// Settings, Connections, Channels (ADR-103). Message inboxes that save reply drafts.
export function ChannelsSettingsPanel() {
  const environmentId = usePrimaryEnvironmentId();
  return (
    <SettingsPageContainer>
      {environmentId === null ? null : <TelegramInboxCard environmentId={environmentId} />}
    </SettingsPageContainer>
  );
}
