import * as Schema from "effect/Schema";
import { ClientSettingsSchema, DEFAULT_INTERFACE_FONT_SIZE, type ClientSettings } from "@orbit/contracts";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "orbit:client-settings:v1";

// Older profiles persisted every default, including the original 16px interface size.
const storedSettings = Schema.Struct({
  ...ClientSettingsSchema.fields,
  compactSizeDefault: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Literal(13)])),
});

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  const saved = getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, storedSettings);
  if (!saved) return null;
  const { compactSizeDefault, ...settings } = saved;
  const priorDefault = compactSizeDefault === true ? 12 : 16;
  return compactSizeDefault !== 13 && settings.fontSizeInterface === priorDefault
    ? { ...settings, fontSizeInterface: DEFAULT_INTERFACE_FONT_SIZE }
    : settings;
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, { ...settings, compactSizeDefault: 13 }, storedSettings);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
