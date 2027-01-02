import { computerName } from "../../lib/macDefaults";
import {
  DECISION_ROLE_PROVIDERS,
  DECISION_ROLES,
  SERVER_DECISION_ROLES,
  type DecisionModels,
  type DecisionProvider,
  type DecisionRole,
} from "@orbit/contracts";
import { useState } from "react";

import {
  updateClientSettings,
  useClientSettings,
  usePrimarySettings,
  usePrimarySettingsAvailable,
  useUpdatePrimarySettings,
} from "~/hooks/useSettings";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/select";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";

// ADR-119. A fast cloud decision model is opt-in for each role. It only proposes; the owner decides. Off by default: a role with no entry is off.

const ROLE_TEXT: Readonly<Record<DecisionRole, { title: string; sends: string }>> = {
  task_kind: {
    title: "Suggest the kind of work of a task",
    sends: `Sends the title and detail of the task to the provider you pick. Laya keeps them on this ${computerName}.`,
  },
  // ADR-182. It reads the owner's chat text, so only Laya (on this Mac) is offered for it.
  delegation: {
    title: "Suggest the team for big requests",
    sends: `Suggests the team when a request looks big. Runs on this ${computerName}.`,
  },
};
const PROVIDER_LABELS: Readonly<Record<DecisionProvider, string>> = { openrouter: "OpenRouter", openai: "OpenAI", laya: "Laya (local)" };
const MODEL_PLACEHOLDERS: Readonly<Record<DecisionProvider, string>> = {
  openrouter: "google/gemini-2.5-flash",
  openai: "gpt-4.1-mini",
  laya: "auto",
};
/** Laya has one model name that matters: `auto`. */
const LAYA_DEFAULT_MODEL = "auto";

/** The decision models without `role`: a new object, the input stays as it was. */
export function withoutDecisionRole(models: DecisionModels, role: DecisionRole): DecisionModels {
  return Object.fromEntries(Object.entries(models).filter(([key]) => key !== role));
}

/** The roles that the sidecar runs itself are saved in the server settings; the others in the settings of this device. */
export const isServerDecisionRole = (role: DecisionRole): boolean => (SERVER_DECISION_ROLES as ReadonlyArray<string>).includes(role);

function DecisionRoleRow({
  role,
  saved,
  all,
  save,
  disabled = false,
}: {
  role: DecisionRole;
  saved: DecisionModels[string] | undefined;
  all: DecisionModels;
  save: (next: DecisionModels) => void;
  disabled?: boolean;
}) {
  // The draft stays here until the model text is not empty: an entry with an empty model is never saved.
  const [on, setOn] = useState(saved !== undefined);
  const providers = DECISION_ROLE_PROVIDERS[role];
  const [provider, setProvider] = useState<DecisionProvider>(saved?.provider ?? providers[0] ?? "openrouter");
  const [model, setModel] = useState(saved?.model ?? "");
  const text = ROLE_TEXT[role];

  const commit = (nextProvider: DecisionProvider, nextModel: string) => {
    const trimmed = nextModel.trim();
    if (trimmed !== "") save({ ...all, [role]: { provider: nextProvider, model: trimmed } });
  };
  const toggle = (next: boolean) => {
    setOn(next);
    if (!next) save(withoutDecisionRole(all, role));
    // A role that only runs on this Mac has one choice, so the switch saves it at once.
    else if (providers.length === 1 && providers[0] === "laya") commit("laya", model.trim() === "" ? LAYA_DEFAULT_MODEL : model);
  };

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5 sm:px-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium">{text.title}</div>
          <div className="text-xs text-muted-foreground">{text.sends}</div>
        </div>
        <Switch aria-label={text.title} checked={on} disabled={disabled} onCheckedChange={toggle} />
      </div>
      {on ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="Provider"
              className="w-36"
              value={provider}
              onChange={(event) => {
                const next = event.target.value as DecisionProvider;
                const nextModel = next === "laya" && model.trim() === "" ? LAYA_DEFAULT_MODEL : model;
                setProvider(next);
                setModel(nextModel);
                commit(next, nextModel);
              }}
            >
              {providers.map((item) => (
                <option key={item} value={item}>
                  {PROVIDER_LABELS[item]}
                </option>
              ))}
            </NativeSelect>
            <Input
              aria-label="Model"
              className="min-w-48 flex-1"
              placeholder={MODEL_PLACEHOLDERS[provider]}
              value={model}
              onChange={(event) => {
                setModel(event.target.value);
                commit(provider, event.target.value);
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {provider === "laya"
              ? `Runs the Laya model on this ${computerName}. No key and no network. Needs Laya installed at ~/laya (or set ORBIT_LAYA_MCP). It suggests; you decide.`
              : `Uses the OpenRouter or OpenAI key you saved under Voice. The key stays on this ${computerName}'s server.`}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** How many roles are on: a saved entry counts only for a role that exists and for a provider that the role allows. */
export function countDecisionRolesOn(client: DecisionModels, server: DecisionModels): number {
  return DECISION_ROLES.filter((role) => {
    const entry = (isServerDecisionRole(role) ? server : client)[role];
    return entry !== undefined && DECISION_ROLE_PROVIDERS[role].includes(entry.provider);
  }).length;
}

export function DecisionModelsSettings() {
  const decisionModels = useClientSettings((settings) => settings.decisionModels);
  const serverDecisionModels = usePrimarySettings((settings) => settings.serverDecisionModels);
  const serverAvailable = usePrimarySettingsAvailable();
  const updateSettings = useUpdatePrimarySettings();
  return (
    <FoldedSettingsSection
      id="decision-models"
      title="Decision models"
      summary={`${countDecisionRolesOn(decisionModels, serverDecisionModels)} of ${DECISION_ROLES.length} on`}
    >
      <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
        Saved on this device. Off by default. A decision model only suggests; you decide.
      </p>
      {DECISION_ROLES.map((role) =>
        isServerDecisionRole(role) ? (
          <DecisionRoleRow
            // The server settings can load after the first render, so the row starts again when the saved state changes.
            key={`${role}:${serverDecisionModels[role] === undefined ? "off" : "on"}`}
            role={role}
            saved={serverDecisionModels[role]}
            all={serverDecisionModels}
            save={(next) => void updateSettings({ serverDecisionModels: next })}
            disabled={!serverAvailable}
          />
        ) : (
          <DecisionRoleRow
            key={role}
            role={role}
            saved={decisionModels[role]}
            all={decisionModels}
            save={(next) => void updateClientSettings({ decisionModels: next })}
          />
        ),
      )}
    </FoldedSettingsSection>
  );
}
