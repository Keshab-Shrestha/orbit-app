// @effect-diagnostics nodeBuiltinImport:off -- Supervised MCP transport outside the Effect runtime.
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { chatGrants } from "./ChatGrants.ts";
import { toExternalMcpServer, type PluginGrant } from "./OrbitPlugins.ts";
import type { createPluginSupervisor } from "./PluginProcesses.ts";

type Supervisor = Awaited<ReturnType<typeof createPluginSupervisor>>;
export type PluginRequest = {
  readonly server?: string | undefined;
  readonly tool?: string | undefined;
  readonly arguments?: Record<string, unknown> | undefined;
};
export type ChatPluginHost = (
  project: string,
  request: PluginRequest,
  signal: AbortSignal,
) => Promise<string>;

export function chatPluginHost(
  host: Supervisor,
  threadId: string,
  live: () => Promise<boolean>,
  grants = chatGrants,
): ChatPluginHost {
  return async (projectId, request, signal) => {
    const selected = await grants.selected(projectId, threadId);
    if (!(await live()) || signal.aborted) throw Error();
    if (!request.server && !request.tool) {
      return JSON.stringify(selected.map(({ id, name }) => ({ id, name })));
    }
    const plugin = selected.find((p) => p.id === request.server);
    if (!plugin) throw Error();
    const config = toExternalMcpServer(plugin, new Set(["orbit"]));
    if (!config) throw Error();
    const grant: PluginGrant = {
      id: plugin.id,
      source: plugin.source,
      scope: { agentId: "chat", projectId, threadId },
    };
    const check = async () =>
      !signal.aborted &&
      (await live()) &&
      (await grants.selected(projectId, threadId)).some(
        (p) => p.id === plugin.id && p.source === plugin.source,
      );
    const session = randomUUID();
    const client = new Client({ name: "Orbit", version: "1" }, { capabilities: {} });
    try {
      const [wrapped] = host.wrap(session, [config], check, new Map([[config.name, grant]]));
      if (wrapped?.type !== "stdio") throw Error();
      const transport = new StdioClientTransport({
        command: wrapped.command,
        args: [...wrapped.args],
        stderr: "ignore",
      });
      await client.connect(transport, { signal, timeout: 20000 });
      let cursor: string | undefined;
      const tools = new Map<string, unknown>();
      const seen = new Set<string>();
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15000 });
        for (const tool of page.tools) {
          if (!/^[-.a-zA-Z0-9_/:]{1,128}$/.test(tool.name)) continue;
          if (request.tool === tool.name) {
            if (!(await check())) throw Error();
            const result = await client.callTool(
              { name: tool.name, arguments: request.arguments ?? {} },
              undefined,
              { signal, timeout: 120000 },
            );
            if (result.isError) throw Error();
            const text = JSON.stringify({
              content: result.content,
              structuredContent: result.structuredContent,
            });
            return text.length <= 64000
              ? text
              : text.slice(0, 64000) + "\n[Tool result truncated. Do not repeat the action.]";
          }
          if (!request.tool)
            tools.set(tool.name, {
              name: tool.name,
              description: tool.description?.slice(0, 500),
              inputSchema: tool.inputSchema,
            });
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw Error();
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (request.tool || !(await check())) throw Error();
      return JSON.stringify([...tools.values()]);
    } finally {
      host.revoke(session);
      await client.close().catch(() => {});
    }
  };
}
