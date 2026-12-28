export const viralEndpoint = "https://app.viralexplainers.com/mcp";
export const composioEndpoint = "https://connect.composio.dev/mcp";
export const renderEndpoint = "https://mcp.render.com/mcp";

export const directPlugins: ReadonlyMap<string, string> = new Map([
  ["render", renderEndpoint],
  ["higgsfield", "https://mcp.higgsfield.ai/mcp"],
  ["notion", "https://mcp.notion.com/mcp"],
  ["figma", "https://mcp.figma.com/mcp"],
  ["linear", "https://mcp.linear.app/mcp"],
  ["sentry", "https://mcp.sentry.dev/mcp"],
  ["viral-explainers", viralEndpoint],
  ["composio", composioEndpoint],
]);

const bySource = new Map([...directPlugins].map(([id, url]) => [url, id]));

export function pluginService(source: string): string {
  const direct = bySource.get(source);
  if (direct) return direct;
  if (source === "https://api.githubcopilot.com/mcp/") return "github";
  if (/^https:\/\/mcp\.supabase\.com\/mcp(?:\?|$)/.test(source)) return "supabase";
  if (/^npx -y @shopify\/dev-mcp(?:@(?:[0-9.]+|latest))?$/.test(source)) return "shopify";
  if (/^npx -y @playwright\/mcp(?:@(?:[0-9.]+|latest))? --isolated$/.test(source))
    return "playwright";
  return "mcp";
}
