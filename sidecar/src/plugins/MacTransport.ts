// @effect-diagnostics nodeBuiltinImport:off -- Private stdio to Streamable HTTP relay.
import { taskChannel, type Receipt } from "./MacTasks.ts";
import { journal } from "./MacActivity.ts";
import type { PluginGrant } from "./OrbitPlugins.ts";
import { createInterface } from "node:readline";
import type { Socket } from "node:net";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { bearer, validAccountUrl } from "./MacAccounts.ts";

export const bridge = String.raw`
const [path, ticket] = process.argv.slice(1);
const stream = require('node:net').connect(path);
stream.on('error',()=>process.exit(1));
stream.on('close',()=>process.exit(0));
stream.on('connect',()=>{stream.write(ticket+'\n');process.stdin.pipe(stream);stream.pipe(process.stdout)});
`;

export type Remote = {
  grant?: PluginGrant | undefined;
  url: string;
  id: string;
  check: () => Promise<boolean>;
};
export async function relay(socket: Socket, resolve: (ticket: string) => Remote | undefined) {
  const input = createInterface({ input: socket, crlfDelay: Infinity });
  let client: StreamableHTTPClientTransport | undefined;
  let target: Remote | undefined;
  const calls = new Map<string | number, Receipt>();
  const controller = new AbortController();
  const tasks = taskChannel(async (message) => {
    if (!client) throw Error();
    await client.send(message);
  }, controller.signal);
  let initializeId: string | number | undefined;
  socket.once("close", () => {
    controller.abort();
    void client?.close();
  });
  const reply = (data: unknown) => {
    if (socket.writable) socket.write(JSON.stringify(data) + "\n");
  };
  try {
    for await (const line of input) {
      if (!client) {
        const remote = resolve(line);
        if (!remote || !(await remote.check())) break;
        target = remote;
        const url = new URL(remote.url);
        if (
          url.username ||
          url.password ||
          (url.protocol !== "https:" &&
            !(
              url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
            ))
        )
          break;
        client = new StreamableHTTPClientTransport(url, {
          fetch: async (resource, init) => {
            if (!(await remote.check())) throw Error("Access denied");
            const target = new URL(resource instanceof Request ? resource.url : String(resource));
            if (target.href !== url.href) throw Error("Invalid destination");
            const headers = new Headers(init?.headers);
            const token = validAccountUrl(remote.url)
              ? await bearer(remote.id, remote.url)
              : undefined;
            if (token) headers.set("Authorization", "Bearer " + token);
            const signal = init?.signal
              ? AbortSignal.any([controller.signal, init.signal])
              : controller.signal;
            // @effect-diagnostics-next-line globalFetch:off -- SDK FetchLike with forced redirect rejection.
            return fetch(resource, { ...init, headers, redirect: "error", signal });
          },
        });
        client.onmessage = (message) => {
          if (tasks.intercept(message)) return;
          if ("result" in message && message.id === initializeId)
            tasks.capabilities(message.result.capabilities);
          if ("result" in message && typeof message.result.protocolVersion === "string")
            client?.setProtocolVersion(message.result.protocolVersion);
          if ("id" in message && message.id != null && !("method" in message)) {
            const receipt = calls.get(message.id);
            if (receipt && "result" in message && message.result.task && !message.result.isError)
              tasks.attach(receipt, message.result.task);
            else
              receipt?.(
                "error" in message || ("result" in message && message.result.isError)
                  ? "Failed"
                  : "Completed",
              );
            calls.delete(message.id);
          }
          reply(message);
        };
        await client.start();
        continue;
      }
      const message = JSONRPCMessageSchema.parse(JSON.parse(line));
      if ("id" in message && message.id != null && "method" in message) {
        if (calls.has(message.id) || String(message.id).startsWith("orbit-control-")) break;
        if (message.method === "initialize") initializeId = message.id;
      }
      if (
        "method" in message &&
        ![
          "initialize",
          "ping",
          "tools/list",
          "resources/list",
          "resources/templates/list",
          "prompts/list",
          "notifications/initialized",
          "notifications/cancelled",
          "notifications/progress",
        ].includes(message.method)
      ) {
        if (!("id" in message) || message.id == null || !target?.grant || calls.has(message.id))
          break;
        const tool =
          message.method === "tools/call" ? String(message.params?.name ?? "") : message.method;
        const finish = await journal.review(target.grant, tool, controller.signal, target.check);
        if (!finish) {
          reply({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32003, message: "Orbit did not authorize this action." },
          });
          continue;
        }
        calls.set(message.id, finish);
      }
      // Allow notifications/cancellation to overtake an in-flight stream. Never replay a POST.
      void client.send(message).catch(() => {
        if ("id" in message && message.id != null) {
          calls.get(message.id)?.("Unknown");
          calls.delete(message.id);
        }
        if ("id" in message && "method" in message)
          reply({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32001,
              message: "Remote outcome unknown. Check access and provider status before retrying.",
            },
          });
      });
    }
  } finally {
    controller.abort();
    await client?.close();
    socket.destroy();
  }
}
