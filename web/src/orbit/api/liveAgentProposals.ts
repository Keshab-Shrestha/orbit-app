// The live agent-proposal calls over `/orbit/api` (ADR-146). See core/API.md, section Agent proposals.
import type { AgentProposal, AgentProposalsApi } from "./agentProposalTypes";
import type { LiveHttp } from "./liveHttp";
import type { Agent } from "./types";

const seg = (value: string) => encodeURIComponent(value);

export function liveAgentProposals(http: LiveHttp): AgentProposalsApi {
  return {
    list: async () => (await http.request<{ items: AgentProposal[] }>("GET", "/agent-proposals")).items,
    approve: (id) => http.request<Agent>("POST", `/agent-proposals/${seg(id)}/approve`),
    reject: async (id) => {
      await http.request<undefined>("POST", `/agent-proposals/${seg(id)}/reject`);
    },
  };
}
