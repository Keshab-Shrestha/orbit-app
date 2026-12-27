import { macDesktop } from "../lib/macDefaults";
import { useVoiceActions } from "../orbit/voice/voiceActions";
import { OrbitPortrait } from "../motion/OrbitPortrait";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { MessageSquareDashedIcon, PlusIcon, PlugIcon } from "lucide-react";
import { Link } from "@tanstack/react-router";

import { useAddProject } from "../hooks/useAddProjectFromFolder";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../state/environments";
import { isFirstChatProviderReady } from "../providerInstances";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const contentArea = workspaceAreaProps("home", 1, "Home");
  const addProject = useAddProject();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);
  const providers = useEnvironmentProviders();
  const available = scratchTargetEnvironmentId === null ? undefined : providers.get(scratchTargetEnvironmentId);
  const needsProvider = scratchTargetEnvironmentId !== null && available !== undefined && !available.some(isFirstChatProviderReady);

  const draftEnvironment = macDesktop && needsProvider ? scratchTargetEnvironmentId : null;
  const draft = () => {
    if (draftEnvironment) void startScratchThread(draftEnvironment);
    return "Opening a draft. Connect a provider when you are ready to send.";
  };
  useVoiceActions(draftEnvironment ? [{ phrases: ["start a draft", "write a draft"], run: draft }] : []);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <div className="w-full max-w-lg px-8 py-12">
            <EmptyHeader className="max-w-none">
              <OrbitPortrait compact />
              <EmptyTitle>Start a chat</EmptyTitle>
              <EmptyDescription>
                {scratchTargetEnvironmentId === null
                  ? "Add a project to start your first thread."
                  : needsProvider ? "Connect one AI provider to send your first message. You can start without a project." : "Ask a question, or add a project to work with your files."}
              </EmptyDescription>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                {needsProvider ? (
                  <Button size="sm" render={<Link to="/settings/providers" search={{ environmentId: scratchTargetEnvironmentId, firstChat: true }} />}>
                    <PlugIcon className="size-4" />
                    Connect a provider
                  </Button>
                ) : scratchTargetEnvironmentId !== null ? (
                  <Button
                    size="sm"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquareDashedIcon className="size-4" />
                    New chat
                  </Button>
                ) : null}
                {draftEnvironment && (
                  <Button size="sm" variant="outline" onClick={draft}>
                    <MessageSquareDashedIcon className="size-4" />
                    Start a draft
                  </Button>
                )}
                <Button size="sm" variant={scratchTargetEnvironmentId === null ? "default" : "outline"} onClick={addProject}>
                  <PlusIcon className="size-4" />
                  Add project
                </Button>
              </div>
            </EmptyHeader>
          </div>
        </Empty>
      </div>
    </SidebarInset>
  );
}
