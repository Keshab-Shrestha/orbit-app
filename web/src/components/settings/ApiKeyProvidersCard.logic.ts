import {
  API_KEY_PROVIDER_MAX,
  hostOfBaseUrl,
  parseModelNames,
  validateApiKey,
  validateApiKeyProviderForm,
  validateBaseUrl,
  validateLabel,
  validateModelNames,
  type ApiKeyProviderActionInput,
  type ApiKeyProviderEntry,
  type ApiKeyProviderList,
  type ApiKeyProviderTestResult,
} from "@orbit/contracts";

// ADR-092 and ADR-093. What the API key providers card shows. No React here, so a test can check each state.

export interface ApiKeyFormDraft {
  /** The id of the entry that is edited, or null while a new one is added. */
  readonly editingId: string | null;
  readonly label: string;
  readonly baseUrl: string;
  /** One name per line or comma separated. */
  readonly modelsText: string;
  readonly apiKey: string;
}

export const EMPTY_API_KEY_FORM: ApiKeyFormDraft = {
  editingId: null,
  label: "",
  baseUrl: "",
  modelsText: "",
  apiKey: "",
};

export const KEEP_KEY_NOTE = "Leave empty to keep the saved key";

export const draftFromEntry = (entry: ApiKeyProviderEntry): ApiKeyFormDraft => ({
  editingId: entry.instanceId,
  label: entry.label,
  baseUrl: entry.baseUrl,
  modelsText: entry.models.join("\n"),
  apiKey: "",
});

export interface ApiKeyFormView {
  readonly isEditing: boolean;
  /** The host that receives the key, or null while the URL is not valid. */
  readonly host: string | null;
  readonly hostLine: string;
  /** A hint for the first field that blocks Save. Null when nothing is typed yet or all is valid. */
  readonly problem: string | null;
  readonly canSave: boolean;
  readonly saveAction: ApiKeyProviderActionInput | null;
}

function checkDraft(draft: ApiKeyFormDraft) {
  const models = parseModelNames(draft.modelsText);
  if (draft.editingId === null) {
    return validateApiKeyProviderForm({
      label: draft.label,
      baseUrl: draft.baseUrl,
      models,
      apiKey: draft.apiKey,
    });
  }
  // Editing: a blank key keeps the saved key, so it is not checked.
  const label = validateLabel(draft.label);
  if (!label.ok) return label;
  const url = validateBaseUrl(draft.baseUrl);
  if (!url.ok) return url;
  const names = validateModelNames(models);
  if (!names.ok) return names;
  const key = draft.apiKey.trim().length === 0 ? null : validateApiKey(draft.apiKey);
  if (key !== null && !key.ok) return key;
  return {
    ok: true as const,
    value: {
      label: label.value,
      baseUrl: url.value,
      models: names.value,
      apiKey: key === null ? "" : key.value,
    },
  };
}

export function apiKeyFormView(draft: ApiKeyFormDraft, entryCount: number, busy: boolean): ApiKeyFormView {
  const isEditing = draft.editingId !== null;
  const url = validateBaseUrl(draft.baseUrl);
  const host = url.ok ? hostOfBaseUrl(url.value) : null;
  const form = checkDraft(draft);
  const untouched =
    !isEditing && draft.apiKey === "" && draft.label === "" && draft.baseUrl === "" && draft.modelsText === "";
  const full = !isEditing && entryCount >= API_KEY_PROVIDER_MAX;
  const problem = full
    ? `You can save at most ${API_KEY_PROVIDER_MAX} API key providers. Remove one first.`
    : untouched || form.ok
      ? null
      : form.message;
  const saveAction: ApiKeyProviderActionInput | null = !form.ok
    ? null
    : draft.editingId === null
      ? {
          action: "save",
          label: form.value.label,
          baseUrl: form.value.baseUrl,
          models: [...form.value.models],
          apiKey: form.value.apiKey,
        }
      : {
          action: "update",
          instanceId: draft.editingId,
          label: form.value.label,
          baseUrl: form.value.baseUrl,
          models: [...form.value.models],
          ...(form.value.apiKey === "" ? {} : { apiKey: form.value.apiKey }),
        };
  return {
    isEditing,
    host,
    hostLine: host === null ? "Enter a valid base URL to see the host that gets your key." : `The key goes to ${host}.`,
    problem,
    canSave: !busy && form.ok && !full,
    saveAction,
  };
}

export const apiKeyEntriesView = (list: ApiKeyProviderList | null) => list?.entries ?? [];

export const modelsCountLabel = (count: number) =>
  count === 0 ? "No model names" : count === 1 ? "1 model" : `${count} models`;

/** Connected is calm text. A failure is error text. */
export const testResultView = (result: ApiKeyProviderTestResult) => ({
  tone: result.ok ? ("ok" as const) : ("error" as const),
  text: result.message,
});

/** A test answer has `ok`. A list answer has `entries`. */
export const isTestResult = (value: unknown): value is ApiKeyProviderTestResult =>
  typeof value === "object" && value !== null && "ok" in value && "message" in value;
