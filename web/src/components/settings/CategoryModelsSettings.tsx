import { macDesktop } from "../../lib/macDefaults";
import { TASK_CATEGORIES, type ModelSelection, type TaskCategory } from "@orbit/contracts";
import { createModelSelection } from "@orbit/shared/model";

import { CATEGORY_HINTS, CATEGORY_LABELS } from "~/orbit/helpers/taskCategory";
import { updateClientSettings, useClientSettings, usePrimarySettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
  selectsPlanAgent,
} from "../../modelSelection";
import { useEnvironmentProviders, usePrimaryEnvironment } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "./settingsLayout";
import type { CategoryModels } from "@orbit/contracts";

/** The model map without `kind`: a new object, the input stays as it was. */
export function withoutCategoryModel(models: CategoryModels, kind: TaskCategory): CategoryModels {
  return Object.fromEntries(Object.entries(models).filter(([key]) => key !== kind));
}

export function CategoryModelsSettings() {
  const categoryModels = useClientSettings((settings) => settings.categoryModels);
  const settings = usePrimarySettings();
  const environment = usePrimaryEnvironment();
  const environmentId = environment?.environmentId ?? null;
  const providersByEnvironment = useEnvironmentProviders();
  const providers = (
    (environment?.serverConfig ? providersByEnvironment.get(environment.environmentId) : undefined) ??
    EMPTY_SERVER_PROVIDERS
  ).filter((provider) => provider.supportsTextGeneration !== false);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const fallback = resolveAppModelSelectionState(settings, providers);

  const save = (kind: TaskCategory, selection: ModelSelection) =>
    updateClientSettings({ categoryModels: { ...categoryModels, [kind]: selection } });

  return (
    <FoldedSettingsSection
      id="category-models"
      title="Model by kind of work"
      summary={`${Object.keys(categoryModels).length} of ${TASK_CATEGORIES.length} set`}
    >
      <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
        Saved on this device. {macDesktop ? "Explicit choices take priority over automatic routing for labeled tasks." : "A task with no kind, or a kind with no model, uses the project default."}
      </p>
      {TASK_CATEGORIES.map((kind) => {
        const chosen = categoryModels[kind];
        const selection = chosen ?? fallback;
        const entry = instanceEntries.find((item) => item.instanceId === selection.instanceId);
        const options = getTextGenerationModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
        );
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4"
          >
            <div className="min-w-0 flex-1 basis-56">
              <div className="text-sm font-medium">{CATEGORY_LABELS[kind]}</div>
              <div className="text-xs text-muted-foreground">{CATEGORY_HINTS[kind]}</div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <ProviderModelPicker
                environmentId={environmentId}
                activeInstanceId={selection.instanceId}
                model={selection.model}
                lockedProvider={null}
                instanceEntries={instanceEntries}
                modelOptionsByInstance={options}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                triggerAriaLabel={`${CATEGORY_LABELS[kind]} model`}
                {...(chosen ? {} : { triggerLabel: "Project default" })}
                onInstanceModelChange={(instanceId, model) =>
                  save(kind, createModelSelection(instanceId, model))
                }
              />
              {chosen && entry ? (
                <TraitsPicker
                  provider={entry.driverKind}
                  models={entry.models}
                  model={chosen.model}
                  modelOptions={chosen.options ?? []}
                  allowPromptInjectedEffort={false}
                  includePlanAgent={selectsPlanAgent(chosen.options)}
                  triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                  onModelOptionsChange={(next) =>
                    save(kind, createModelSelection(chosen.instanceId, chosen.model, next))
                  }
                />
              ) : null}
              <Button
                size="sm"
                variant="outline"
                disabled={!chosen}
                onClick={() => updateClientSettings({ categoryModels: withoutCategoryModel(categoryModels, kind) })}
              >
                Use project default
              </Button>
            </div>
          </div>
        );
      })}
    </FoldedSettingsSection>
  );
}
