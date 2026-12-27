import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const renderEndpoint = "https://mcp.render.com/mcp";
export const accountMetadata = new Map([
  ["https://mcp.linear.app/mcp", "https://mcp.linear.app/.well-known/oauth-protected-resource/mcp"],
  ["https://mcp.sentry.dev/mcp", "https://mcp.sentry.dev/.well-known/oauth-protected-resource/mcp"],
  [renderEndpoint, "https://mcp.render.com/.well-known/oauth-protected-resource/mcp"],
  ["https://mcp.higgsfield.ai/mcp", "https://mcp.higgsfield.ai/.well-known/oauth-protected-resource/mcp"],
  ["https://mcp.notion.com/mcp", "https://mcp.notion.com/.well-known/oauth-protected-resource/mcp"],
  ["https://mcp.figma.com/mcp", "https://mcp.figma.com/.well-known/oauth-protected-resource/mcp"],
  ["https://app.viralexplainers.com/mcp", "https://app.viralexplainers.com/.well-known/oauth-protected-resource/mcp"],
  ["https://connect.composio.dev/mcp", "https://connect.composio.dev/.well-known/oauth-protected-resource"],
]);

// Only discovery is available on this channel. The plugin URL and credential
// come from the desktop store and Keychain, never from the renderer.
export async function probeAccount(
  source: string,
  signal: AbortSignal,
  credential: () => Promise<string | undefined>,
  request: typeof fetch = fetch,
) {
  if (!accountMetadata.has(source)) return { error: "unavailable" };
  let error = "connection";
  const client = new Client({ name: "Orbit", version: "1" }, { capabilities: {} });
  const transport = new StreamableHTTPClientTransport(new URL(source), {
    fetch: async (input, init) => {
      if ((input instanceof Request ? input.url : String(input)) !== source) throw Error();
      const token = await credential();
      if (!token) {
        error = "signin";
        throw Error();
      }
      const headers = new Headers(init?.headers);
      headers.set("Authorization", "Bearer " + token);
      const response = await request(input, {
        ...init, headers, redirect: "error",
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      });
      if (init?.method === "POST") {
        if (response.status === 401) error = "signin";
        if (response.status === 403) error = "denied";
      }
      return response;
    },
  });
  try {
    await client.connect(transport, { signal });
    const names = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await client.listTools(cursor ? { cursor } : {}, { signal });
      for (const tool of result.tools) {
        if (tool.name.length <= 128 && !/\p{Cc}/u.test(tool.name)) names.add(tool.name);
        if (names.size === 200) break;
      }
      cursor = result.nextCursor;
      if (!cursor || names.size === 200) break;
    }
    return { tools: [...names] };
  } catch {
    return { error };
  } finally {
    await client.close().catch(() => {});
  }
}
