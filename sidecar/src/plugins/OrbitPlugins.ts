import type { ExternalMcpServerConfig } from "@orbit/provider-core/server/mcpSession";
import { sendComputerCommand, type ComputerOutcome } from "../computer/ComputerClient.ts";

export interface OrbitPluginEntry {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly agent_ids?: ReadonlyArray<string>;
}

/**
 * Quote-aware command splitter matching `core/orbit-proxy/src/api/mcp_probe.rs` without a shell.
 */
export function splitCommandArgs(source: string): ReadonlyArray<string> | undefined {
  const words: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | undefined;
  let escaped = false;

  for (const ch of source) {
    if (escaped) {
      current += ch;
      inToken = true;
      escaped = false;
      continue;
    }
    if (quote !== undefined) {
      if (ch === quote) {
        quote = undefined;
      } else if (ch === "\\" && quote === '"') {
        escaped = true;
      } else {
        current += ch;
      }
      inToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        words.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== undefined || escaped) {
    return undefined;
  }
  if (inToken) {
    words.push(current);
  }
  return words.length > 0 ? words : undefined;
}

export function sanitizePluginServerName(rawName: string, usedNames: Set<string>): string {
  const normalized = rawName
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  const base = normalized.length > 0 && normalized !== "orbit" ? normalized : "plugin";
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

export function toExternalMcpServer(
  plugin: OrbitPluginEntry,
  usedNames: Set<string>,
): ExternalMcpServerConfig | undefined {
  const source = plugin.source.trim();
  if (source.length === 0) return undefined;

  if (source.startsWith("http://") || source.startsWith("https://")) {
    if (/[\s\u0000-\u001f]/.test(source)) return undefined;
    const name = sanitizePluginServerName(plugin.name, usedNames);
    return { type: "http", name, url: source };
  }

  const parts = splitCommandArgs(source);
  if (parts === undefined || parts.length === 0) return undefined;
  const [command, ...args] = parts;
  if (command === undefined || command.length === 0) return undefined;
  const name = sanitizePluginServerName(plugin.name, usedNames);
  return { type: "stdio", name, command, args };
}

export type PluginScope = { agentId: string; projectId: string; threadId?: string };
export type PluginGrant = { id: string; source: string; scope: PluginScope };

export async function readEnabledOrbitPlugins(
  sendCommand: (command: {
    readonly cmd: "plugin";
    readonly op: "list";
  }) => Promise<ComputerOutcome> = sendComputerCommand,
  scope?: PluginScope | null,
  grants?: Map<string, PluginGrant>,
): Promise<ReadonlyArray<ExternalMcpServerConfig>> {
  // Undefined is the unchanged non-Mac path. Unknown Mac identities never inherit access.
  if (scope === null || (scope && (!scope.agentId || !scope.projectId))) return [];
  try {
    const outcome = await sendCommand({ cmd: "plugin", op: "list" });
    if (outcome.kind !== "reply" || outcome.reply.ok !== true) {
      return [];
    }
    const rawPlugins = outcome.reply.plugins;
    if (!Array.isArray(rawPlugins)) {
      return [];
    }
    const usedNames = new Set<string>(["orbit"]);
    const servers: ExternalMcpServerConfig[] = [];
    for (const item of rawPlugins) {
      if (typeof item !== "object" || item === null) continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.id !== "string" ||
        typeof record.name !== "string" ||
        typeof record.source !== "string"
      ) {
        continue;
      }
      if (scope && (!Array.isArray(record.agent_ids) || !record.agent_ids.includes(scope.agentId)))
        continue;
      const server = toExternalMcpServer(
        { id: record.id, name: record.name, source: record.source },
        usedNames,
      );
      if (server !== undefined) {
        if (scope) grants?.set(server.name, { id: record.id, source: record.source, scope });
        servers.push(server);
      }
    }
    return servers;
  } catch {
    return [];
  }
}
