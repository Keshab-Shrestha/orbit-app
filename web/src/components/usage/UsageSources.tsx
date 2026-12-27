import { useEnvironments } from "../../state/environments";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentSessionState } from "../../state/session";
import {
  classifyProviderEnvironmentAccess,
  isProviderSettingsEnvironmentAvailable,
  resolveRemoteOperateAccess,
} from "../settings/ProviderSettingsPanel.logic";
import { UsageProviderSettings } from "../settings/UsageProviderSettings";
import type { EnvironmentPresentation } from "../../state/environments";

/**
 * The "Sources" tab of the Usage page: the CLI Proxy hubs that feed Limits (ADR-101). It moved here from Settings >
 * Providers. The settings are the same: they live in the server settings of each environment.
 */
export function UsageSources() {
  const { environments } = useEnvironments();
  const available = environments.filter((environment) =>
    isProviderSettingsEnvironmentAvailable({
      connectionPhase: environment.connection.phase,
      hasServerConfig: environment.serverConfig !== null,
    }),
  );
  if (available.length === 0) {
    return <p className="text-sm text-muted-foreground">Connect an environment to set up usage sources.</p>;
  }
  return (
    <div className="space-y-6">
      {available.map((environment) => (
        <div key={environment.environmentId} className="space-y-2">
          {available.length > 1 ? (
            <p className="px-3 text-xs text-muted-foreground sm:px-4">{environment.label}</p>
          ) : null}
          <EnvironmentUsageSources environment={environment} />
        </div>
      ))}
    </div>
  );
}

function EnvironmentUsageSources({ environment }: { readonly environment: EnvironmentPresentation }) {
  const settings = useEnvironmentSettings(environment.environmentId);
  const session = useEnvironmentSessionState(environment.environmentId);
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: session.data,
      isPending: session.isPending,
      hasError: session.hasError,
    }),
  });
  if (access.kind !== "editable" && access.kind !== "read-only") return null;
  return (
    <UsageProviderSettings
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
      sources={settings.usageLimitSources}
      readOnly={access.kind === "read-only"}
    />
  );
}
