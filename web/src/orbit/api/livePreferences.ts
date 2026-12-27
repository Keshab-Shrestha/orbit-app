// The live preferences calls over `/orbit/api`. See the Preferences contract.
import type { LiveHttp } from "./liveHttp";
import type { PreferencesApi } from "./preferencesTypes";

export function livePreferences(http: LiveHttp): PreferencesApi {
  return {
    get: () => http.request("GET", "/preferences"),
    put: (values) => http.request("PUT", "/preferences", { values }),
  };
}
