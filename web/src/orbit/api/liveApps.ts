// The live Apps calls over `/orbit/api` (ADR-076). See core/API.md, section Apps.
import type { AppProposal, AppVersion, AppVersionPage, AppProposalPage, AppsApi, OrbitApp, OrbitAppPage } from "./appsTypes";
import type { LiveHttp } from "./liveHttp";
import type { Id } from "./types";

const seg = (value: string) => encodeURIComponent(value);

export function liveApps(http: LiveHttp): AppsApi {
  const items = async <T>(path: string) => (await http.request<{ items: T[] }>("GET", path)).items;
  return {
    list: () => items<OrbitApp>("/apps"),
    page: (id) => http.request<OrbitAppPage>("GET", `/apps/${seg(id)}`),
    versions: (id) => items<AppVersion>(`/apps/${seg(id)}/versions`),
    version: (id, n) => http.request<AppVersionPage>("GET", `/apps/${seg(id)}/versions/${n}`),
    restore: (id, n) => http.request<OrbitApp>("POST", `/apps/${seg(id)}/restore`, { version: n }),
    remove: async (id) => {
      await http.request<undefined>("DELETE", `/apps/${seg(id)}`);
    },
    notes: {
      get: async (id, key) => (await http.request<{ value: string | null }>("GET", `/apps/${seg(id)}/notes/${seg(key)}`)).value,
      set: async (id, key, value) => {
        await http.request<undefined>("PUT", `/apps/${seg(id)}/notes/${seg(key)}`, { value });
      },
      remove: async (id, key) => {
        await http.request<undefined>("DELETE", `/apps/${seg(id)}/notes/${seg(key)}`);
      },
      keys: (id) => items<string>(`/apps/${seg(id)}/notes`),
    },
    proposals: {
      list: () => items<AppProposal>("/app-proposals"),
      get: (id: Id) => http.request<AppProposalPage>("GET", `/app-proposals/${seg(id)}`),
      approve: async (id) => (await http.request<{ app: OrbitApp | null }>("POST", `/app-proposals/${seg(id)}/approve`)).app,
      reject: async (id) => {
        await http.request<undefined>("POST", `/app-proposals/${seg(id)}/reject`);
      },
    },
  };
}
