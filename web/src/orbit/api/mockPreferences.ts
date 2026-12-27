// The mock of the Preferences area, for a plain browser tab. It keeps the rules of the contract: a `null` removes a key, a put merges,
// the revision grows by one per put, and a bad key or a value over the limit is a 400.
import { OrbitApiError } from "./liveHttp";
import type { MockBus } from "./mockBus";
import { PREFERENCE_VALUE_MAX, type PreferencesApi } from "./preferencesTypes";

const KEY_PATTERN = /^orbit:[A-Za-z0-9:_.-]+$/;

export function createPreferencesMock(bus: MockBus): PreferencesApi {
  let values: Readonly<Record<string, string>> = {};
  let revision = 0;
  return {
    get: async () => ({ values: { ...values }, revision }),
    put: async (patch) => {
      const next: Record<string, string> = { ...values };
      for (const [key, value] of Object.entries(patch)) {
        if (!KEY_PATTERN.test(key)) throw new OrbitApiError(400, "invalid_request", `bad preference key ${key}`);
        if (value === null) delete next[key];
        else if (value.length > PREFERENCE_VALUE_MAX) throw new OrbitApiError(400, "invalid_request", `preference ${key} is too long`);
        else next[key] = value;
      }
      values = next;
      revision += 1;
      bus.emit({ area: "preferences", type: "updated" });
      return { revision };
    },
  };
}
