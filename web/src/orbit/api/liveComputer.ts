// The live Computer area over `/orbit/api/computer/*` (ADR-037). Wire shapes: core/API.md.

import type { LiveHttp } from "./liveHttp";
import { decodeComputerSettings, decodeComputerStatus } from "./computerLive";
import type { ComputerApi, ComputerPerformanceRow, ComputerAuditRow, ComputerSettings, ComputerStatus } from "./computerTypes";

export function liveComputer(http: LiveHttp): ComputerApi {
  return {
    status: async () => decodeComputerStatus(await http.request<ComputerStatus>("GET", "/computer/status")),
    requestPermissions: async () => decodeComputerStatus(await http.request<ComputerStatus>("POST", "/computer/permissions/request")),
    settings: async () => decodeComputerSettings(await http.request<ComputerSettings>("GET", "/computer/settings")),
    updateSettings: async (patch) => decodeComputerSettings(await http.request<ComputerSettings>("PATCH", "/computer/settings", patch)),
    performance: async () => (await http.request<{ items: ComputerPerformanceRow[] }>("GET", "/computer/performance")).items,
    audit: async () => (await http.request<{ items: ComputerAuditRow[] }>("GET", "/computer/audit")).items,
  };
}
