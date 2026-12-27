// The live Projects, Skills, Hub and Plugins calls over `/orbit/api` (ADR-027).
// Projects come from the sidecar through the proxy. Skills are files on disk that the proxy reads. Plugins are Orbit's own
// definitions. The hub reads the skills of one GitHub repo that the owner names (ADR-090). The proxy does the download.
// Nothing is installed until the install call.

import type { LiveHttp } from "./liveHttp";
import type { HubApi, HubLimits, HubStatus, PluginsApi, ProbeStatus, ServiceStatus, SkillsApi, SkillVersion, SkillVersionComparison } from "./knowledgeTypes";
import type { CrudApi } from "./orbitApi";
import type { HubSkill, Id, NewPlugin, NewProject, NewSkill, Plugin, Project, Skill } from "./types";

const seg = (id: Id) => encodeURIComponent(id);

type Base<T extends { readonly id: Id }, TNew> = Pick<CrudApi<T, TNew>, "list" | "get" | "create" | "update" | "remove">;

export function liveProjects(base: Base<Project, NewProject>): CrudApi<Project, NewProject> {
  return base;
}

export function liveSkills(http: LiveHttp, base: Base<Skill, NewSkill>): SkillsApi {
  const versions = (id: Id) => `/skills/${seg(id)}/versions`;
  return {
    ...base,
    status: () => http.request<ServiceStatus>("GET", "/skills/status"),
    versions: async (id) => (await http.request<{ items: SkillVersion[] }>("GET", versions(id))).items,
    compareVersion: (id, version) => http.request<SkillVersionComparison>("GET", `${versions(id)}/${seg(version)}`),
    restoreVersion: (id, version, currentToken) => http.request<void>("POST", `${versions(id)}/${seg(version)}/restore`, { currentToken }),
  };
}

export function livePlugins(http: LiveHttp, base: Base<Plugin, NewPlugin>): PluginsApi {
  return {
    ...base,
    pinVersion: (id, expectedSource, version) => http.request<Plugin>("PATCH", `/plugins/${seg(id)}`, {expectedSource, version}),
    test: (id) => http.request<Plugin>("POST", `/plugins/${seg(id)}/test`),
    status: () => http.request<ProbeStatus>("GET", "/plugins/status"),
    stopTest: (id, token) => http.request<void>("DELETE", `/plugins/${seg(id)}/test/${seg(token)}`),
  };
}

export function liveHub(http: LiveHttp): HubApi {
  const skill = (id: Id, action: string, body?: unknown) => http.request<HubSkill>("POST", `/hub/skills/${seg(id)}/${action}`, body);
  return {
    status: () => http.request<HubStatus>("GET", "/hub/status"),
    search: async (query) => (await http.request<{ items: HubSkill[] }>("GET", `/hub/skills?query=${encodeURIComponent(query.trim())}`)).items,
    limits: () => http.request<HubLimits>("GET", "/hub/limits"),
    revision: (id,restore,expected)=>http.request<[string,string,string]>("POST", `/hub/skills/${seg(id)}/revision`, {restore,expected}),
    install: (id) => skill(id, "install"),
    reject: (id) => skill(id, "reject"),
    uninstall: (id, options) => skill(id, "uninstall", options?.force === true ? { force: true } : undefined),
    update: (id) => skill(id, "update"),
    source: {
      get: async () => (await http.request<{ repo: string | null }>("GET", "/hub/source")).repo,
      set: async (repo) => (await http.request<{ repo: string | null }>("PUT", "/hub/source", { repo })).repo,
    },
  };
}
