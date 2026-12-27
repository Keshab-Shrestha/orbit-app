import {
  DEFAULT_SERVER_SETTINGS,
  resolveProjectProviderInstanceEnabled,
  type ModelSelection,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
} from "@orbit/contracts";
import type { EnvironmentProject } from "@orbit/client-runtime/state/shell";
import { resolveNewThreadModelSelection } from "@orbit/shared/usageLimits";
import { resolveProjectSettings } from "@orbit/shared/projectSettings";

import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";

// ADR-107. The model and the runtime mode of a thread that the mini bar starts: the same defaults as a new thread in the app.

export interface QuickLaunchConfig {
  readonly settings: ServerSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
}

export interface QuickLaunchPlan {
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
}

export const NO_MODEL_MESSAGE = "No model is ready. Open Orbit and set up a provider.";

/** `null` when no provider offers a model. The caller then shows `NO_MODEL_MESSAGE`. */
export function resolveQuickLaunch(
  config: QuickLaunchConfig | undefined,
  project: EnvironmentProject,
  now: number,
  pin: ModelSelection | null = null,
): QuickLaunchPlan | null {
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const providers = config?.providers ?? [];
  const resolved = resolveProjectSettings(settings, project.id, project).settings;
  if (pin && !resolveProjectProviderInstanceEnabled(settings, project.id, pin.instanceId))
    return null;
  const selection = resolveNewThreadModelSelection({
    explicitSelection: pin,
    defaultSelection:
      resolved.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now,
  }).selection;
  return selection === null
    ? null
    : { modelSelection: selection, runtimeMode: resolved.defaultRuntimeMode };
}
