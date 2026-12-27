// The live improvement calls over `/orbit/api`. See the Improver contract.
import type { Improvement, ImprovementsApi, SkillChange, SkillChangeReview } from "./improvementTypes";
import type { LiveHttp } from "./liveHttp";

const seg = (value: string) => encodeURIComponent(value);

export function liveImprovements(http: LiveHttp): ImprovementsApi {
  const act = (id: string, verb: "approve" | "reject" | "revert") => http.request<Improvement>("POST", `/improvements/${seg(id)}/${verb}`);
  const changes = "/improvements/skill-changes";
  return {
    skillChanges: {
      list: async () => (await http.request<{ items: SkillChange[] }>("GET", changes)).items,
      propose: (input) => http.request<SkillChange>("POST", changes, input),
      suggest: () => http.request<{ count: number }>("POST", `${changes}/suggest`),
      review: (id) => http.request<SkillChangeReview>("GET", `${changes}/${seg(id)}`),
      approve: (id, reviewToken) => http.request<SkillChange>("POST", `${changes}/${seg(id)}/approve`, { reviewToken }),
      reject: (id) => http.request<void>("POST", `${changes}/${seg(id)}/reject`),
      restore: (id,merge) => http.request<void>("POST", merge
        ? `/skills/${seg(id)}/merges/${seg(merge)}/undo` : `/skills/${seg(id)}/restore`),
    },
    list: async (state) =>
      (await http.request<{ items: Improvement[] }>("GET", state === undefined ? "/improvements" : `/improvements?state=${seg(state)}`)).items,
    propose: (input) => http.request<Improvement>("POST", "/improvements", input),
    approve: (id) => act(id, "approve"),
    reject: (id) => act(id, "reject"),
    revert: (id) => act(id, "revert"),
  };
}
