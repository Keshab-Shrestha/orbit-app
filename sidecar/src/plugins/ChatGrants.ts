import { pluginService } from "@orbit/shared/pluginServices";
import { sendComputerCommand } from "../computer/ComputerClient.ts";
import type { OrbitPluginEntry } from "./OrbitPlugins.ts";

export async function liveServers(): Promise<OrbitPluginEntry[]> {
  const result = await sendComputerCommand({ cmd: "plugin", op: "list" });
  if (result.kind !== "reply" || !result.reply.ok || !Array.isArray(result.reply.plugins)) {
    throw Error("Plugin store unavailable");
  }
  return result.reply.plugins.filter(
    (p): p is OrbitPluginEntry =>
      typeof p?.id === "string" && typeof p.name === "string" && typeof p.source === "string",
  );
}

// The native main window is the only writer. Model calls never supply a thread or project.
export function createChatGrants(load = liveServers) {
  const scopes = new Map<string, Map<string, string>>();
  const key = (project: string, thread: string) => JSON.stringify([project, thread]);
  async function selected(project: string, thread: string) {
    const grants = scopes.get(key(project, thread));
    if (!grants?.size) return [];
    const live = await load();
    return live.filter((p) => grants.get(p.id) === p.source);
  }
  async function manage(payload: string) {
    const values: unknown = JSON.parse(payload);
    if (
      !Array.isArray(values) ||
      values.length !== 4 ||
      !values.every((v) => typeof v === "string" && v.length <= 384 && !/\p{Cc}/u.test(v))
    )
      throw Error();
    const [project, thread, action, id] = values;
    if (!project || !thread || !["list", "add", "remove"].includes(action)) throw Error();
    const servers = await load();
    const scope = key(project, thread);
    const grants = scopes.get(scope) ?? new Map<string, string>();
    for (const [plugin, source] of grants) {
      if (!servers.some((p) => p.id === plugin && p.source === source)) grants.delete(plugin);
    }
    if (action === "add") {
      const server = servers.find((p) => p.id === id);
      if (!server) throw Error();
      grants.set(id, server.source);
    }
    if (action === "remove") grants.delete(id);
    if (grants.size) scopes.set(scope, grants);
    else scopes.delete(scope);
    return JSON.stringify(
      servers.map((p) => ({
        id: p.id,
        name: p.name,
        service: pluginService(p.source),
        selected: grants.has(p.id),
      })),
    );
  }
  return { selected, manage, clear: () => scopes.clear() };
}

export const chatGrants = createChatGrants();
