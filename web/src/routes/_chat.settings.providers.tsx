import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { EnvironmentId, ProviderInstanceId } from "@orbit/contracts";
import { useState } from "react";

import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { AdvancedContent } from "../components/settings/CategoryLayout";
import { ProjectDefaultsSettings } from "../components/settings/ProjectDefaultsSettings";
import { BackupPage } from "../orbit/pages/Backup";
import { Button } from "../components/ui/button";
import { useScratchProject } from "../hooks/useScratchProject";
import { isFirstChatProviderReady } from "../providerInstances";
import { useEnvironmentProviders } from "../state/environments";

function SettingsProvidersRoute() {
  return <><SettingsProvidersPanel/><AdvancedContent>
    <section data-setting-panel="backup" tabIndex={-1}><BackupPage embedded/></section>
  </AdvancedContent></>;
}

function SettingsProvidersPanel() {
  const target = Route.useSearch();
  const { environment, scope } = useSettingsScope();
  if (!environment) {
    return (
      <p className="p-8 text-sm text-muted-foreground">
        {scope.kind === "environment"
          ? `Reconnect ${scope.label} to set up its providers.`
          : "Connect an environment to set up its providers."}
      </p>
    );
  }
  return (
    <>
    {target.firstChat && <FirstChatSetup environmentId={environment.environmentId} draftId={target.draftId} />}
    <ProjectDefaultsSettings category="models"/>
    <ProviderSettingsPanel
      environmentId={environment.environmentId}
      {...(target.instanceId ? { instanceId: target.instanceId } : {})}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
      scoped
    />
    </>
  );
}

function FirstChatSetup({ environmentId, draftId }: { readonly environmentId: EnvironmentId; readonly draftId: string | undefined }) {
  const providers = useEnvironmentProviders().get(environmentId);
  const ready = providers?.find(isFirstChatProviderReady);
  const { startScratchThread, scratchWorkspaceRootFor } = useScratchProject();
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);

  async function continueToChat() {
    setStarting(true);
    await (async () => {
      if (draftId) await navigate({ to: "/draft/$draftId", params: { draftId }, replace: true });
      else if (scratchWorkspaceRootFor(environmentId)) await startScratchThread(environmentId);
      else await navigate({ to: "/", replace: true });
    })().finally(() => {
      setStarting(false);
    });
  }

  return (
    <section aria-labelledby="first-chat-provider-heading" className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 sm:mx-6">
      <div className="min-w-0">
        <h2 id="first-chat-provider-heading" className="text-sm font-semibold">{ready ? "Ready to chat" : "Connect one provider"}</h2>
        <p className="mt-1 text-sm text-muted-foreground" aria-live="polite">
          {ready ? "Your provider is ready. Send your first message in Chat." : "Choose a provider below and follow its sign-in or setup instructions."}
        </p>
      </div>
      {ready && <Button size="sm" disabled={starting} onClick={() => void continueToChat()}>Continue to chat</Button>}
    </section>
  );
}

export const Route = createFileRoute("/_chat/settings/providers")({
  validateSearch: (raw: Record<string, unknown>) => ({
    ...(typeof raw.environmentId === "string" && raw.environmentId.trim()
      ? { environmentId: EnvironmentId.make(raw.environmentId) }
      : {}),
    ...(typeof raw.instanceId === "string" && raw.instanceId.trim()
      ? { instanceId: ProviderInstanceId.make(raw.instanceId) }
      : {}),
    ...(raw.firstChat === true ? { firstChat: true as const } : {}),
    ...(raw.firstChat === true && typeof raw.draftId === "string" && raw.draftId.trim()
      ? { draftId: raw.draftId }
      : {}),
  }),
  component: SettingsProvidersRoute,
});
