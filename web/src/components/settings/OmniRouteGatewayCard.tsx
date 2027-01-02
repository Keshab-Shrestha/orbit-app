import { computerName } from "../../lib/macDefaults";
import { isAtomCommandInterrupted, squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import type { EnvironmentId, OmniRouteActionInput } from "@orbit/contracts";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { omniRouteCardView } from "./OmniRouteGatewayCard.logic";

// ADR-091. Start and stop the local OmniRoute gateway, save its API key and use it in chats.
// The key field is write-only: the sidecar never sends the key back.

export function OmniRouteGatewayCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const isLocal = primaryEnvironmentId === environmentId;
  const statusQuery = useEnvironmentQuery(
    isLocal ? serverEnvironment.omniRouteStatus({ environmentId, input: {} }) : null,
  );
  const act = useAtomCommand(serverEnvironment.omniRouteAction, { reportFailure: false });
  const [pending, setPending] = useState<OmniRouteActionInput["action"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draftKey, setDraftKey] = useState("");

  // The gateway runs on this Mac. A remote environment has no local dashboard to open.
  if (!isLocal) return null;

  const view = omniRouteCardView(statusQuery.data, pending !== null, pending === "start");

  const run = async (input: OmniRouteActionInput) => {
    if (pending !== null) return;
    setPending(input.action);
    setProblem(null);
    const result = await act({ environmentId, input });
    setPending(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result as never)) {
      const cause = squashAtomCommandFailure(result as never);
      setProblem(cause instanceof Error ? cause.message : String(cause));
    }
    if (input.action === "setApiKey") setDraftKey("");
    statusQuery.refresh();
  };

  const openDashboard = () => {
    if (view.dashboardUrl === null) return;
    void ensureLocalApi()
      .shell.openExternal(view.dashboardUrl)
      .catch(() => setProblem("Could not open the dashboard."));
  };

  return (
    <SettingsSection title="Local gateway: OmniRoute">
      <SettingsRow
        title={
          <span className="inline-flex items-center gap-2">
            OmniRoute
            <Badge variant={view.chipVariant} size="sm">
              {view.chipLabel}
            </Badge>
          </span>
        }
        description={
          view.note ??
          `OmniRoute runs on this ${computerName}. It makes the model calls itself. Orbit starts it only when you click Start.`
        }
        control={
          <div className="flex shrink-0 items-center gap-2">
            {view.canOpenDashboard ? (
              <Button size="sm" variant="outline" onClick={openDashboard}>
                Open dashboard
              </Button>
            ) : null}
            {view.canStop ? (
              <Button size="sm" variant="outline" onClick={() => void run({ action: "stop" })}>
                Stop
              </Button>
            ) : (
              <Button size="sm" disabled={!view.canStart} onClick={() => void run({ action: "start" })}>
                {view.startLabel}
              </Button>
            )}
          </div>
        }
      />
      <SettingsRow
        title="API key"
        description={`${view.keyLabel}. Create the key in the OmniRoute dashboard. Orbit keeps it write-only.`}
        control={
          <div className="flex shrink-0 items-center gap-2">
            <Input
              type="password"
              autoComplete="off"
              size="sm"
              className="w-56"
              placeholder="Paste key"
              aria-label="OmniRoute API key"
              value={draftKey}
              onChange={(event) => setDraftKey(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!view.canSaveKey(draftKey)}
              onClick={() => void run({ action: "setApiKey", apiKey: draftKey.trim() })}
            >
              Save
            </Button>
            {view.canClearKey ? (
              <Button size="sm" variant="ghost-muted" onClick={() => void run({ action: "clearApiKey" })}>
                Clear
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        title="Chats"
        description="Adds OmniRoute as a Claude provider, so you can pick it in a chat."
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={!view.canConnect}
            onClick={() => void run(view.connectAction)}
          >
            {view.connectLabel}
          </Button>
        }
      />
      {problem ?? statusQuery.error ? (
        <p role="alert" className="px-4 pb-3 text-xs text-destructive-foreground">
          {problem ?? statusQuery.error}
        </p>
      ) : null}
    </SettingsSection>
  );
}
