// The live backgrounds list over `/orbit/api`. See the Backgrounds contract.
import type { BackgroundsApi, BackgroundFile } from "./backgroundsTypes";
import type { LiveHttp } from "./liveHttp";

export function liveBackgrounds(http: LiveHttp): BackgroundsApi {
  return {
    list: async () => (await http.request<{ items: BackgroundFile[] }>("GET", "/backgrounds")).items,
    add: (file, suggestedName) =>
      http.send<BackgroundFile>("POST", `/backgrounds?name=${encodeURIComponent(suggestedName)}`, file),
    remove: (name) => http.request<void>("DELETE", `/backgrounds/${encodeURIComponent(name)}`),
  };
}
