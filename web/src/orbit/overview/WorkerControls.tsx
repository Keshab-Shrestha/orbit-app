import type { EnvironmentId } from "@orbit/contracts";
import { AuthDiagnosticsReadScope } from "@orbit/contracts";
import { useEffect, useRef } from "react";

import { macDesktop, macHost } from "../../lib/macDefaults";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { PluginActivity } from "../knowledge/PluginActivity";
import { PluginTimeline } from "../knowledge/PluginTimeline";
import { ActivityScope } from "../voice/voiceActions";
import { useActivity } from "./activity";
import { InternalWorkers } from "./InternalWorkers";

/** Orbit's own workers and processes on one machine, in Settings > Diagnostics. The address hash picks what is open. */
export function WorkerControls({ environmentId, machine }: { readonly environmentId: EnvironmentId | null; readonly machine: string }) {
  const section = useActivity()?.section ?? "";
  const primary = usePrimaryEnvironmentId();
  const body = useRef<HTMLDivElement>(null);
  const pluginId = macDesktop ? /^plugin-activity:([a-zA-Z0-9_-]{1,128})$/.exec(section)?.[1] : undefined;
  const plugins = section === "provider-controls" ? ("providers" as const) : section === "plugin-activity" || !!pluginId;
  const canReadPlugins = useEnvironmentScope(macDesktop && plugins === true && environmentId === primary ? environmentId : null, AuthDiagnosticsReadScope);
  useEffect(() => {
    if (section) body.current?.scrollIntoView({ block: "start" });
  }, [section]);
  return (
    <ActivityScope.Provider value={true}>
      <div ref={body} className="flex scroll-mt-3 flex-col gap-4">
        {macHost && plugins === true && canReadPlugins && <PluginTimeline {...(pluginId ? { only: pluginId } : {})} />}
        {pluginId ? (
          canReadPlugins ? <PluginActivity key={pluginId} id={pluginId} /> : <p role="status">Select the connected Mac with diagnostics access to inspect this server.</p>
        ) : (
          <InternalWorkers key={String(plugins)} pluginActivity={plugins} environmentId={environmentId} machine={machine} />
        )}
      </div>
    </ActivityScope.Provider>
  );
}
