import snapshot from "./marketplaceNames.json";
import { composioEndpoint, renderEndpoint, viralEndpoint } from "./PluginAccount";
import type { PluginsApi } from "../api";

const direct = new Map([
  ["render", renderEndpoint],
  ["higgsfield", "https://mcp.higgsfield.ai/mcp"],
  ["notion", "https://mcp.notion.com/mcp"],
  ["figma", "https://mcp.figma.com/mcp"],
  ["linear", "https://mcp.linear.app/mcp"],
  ["sentry", "https://mcp.sentry.dev/mcp"],
  ["viral-explainers", viralEndpoint],
  ["composio", composioEndpoint],
]);

const shared = new Set(
  `google-drive google-calendar google-meet gmail slack canva google-sheets google-docs
google-slides teams outlook-email outlook-calendar monday-com jira zoom airtable box github gitlab asana
clickup dropbox discord hubspot miro stripe vercel circleci cloudflare zotero datadog posthog shopify
lovable consensus aikido amplitude apollo auth0 buildkite clay clickhouse cloudinary databricks exa
firebase firecrawl fullstory hostinger hunter intercom leadfeeder lusha mapbox mintlify mongodb neon
pagerduty paypal pigment pinecone planetscale postman prisma railway resend rootly sanity shippo
sourcegraph tavily telegram wix workos zoominfo langfuse dynatrace`.split(/\s+/),
);

const titles = new Map([
  ["github", "GitHub"],
  ["gitlab", "GitLab"],
  ["hubspot", "HubSpot"],
  ["clickup", "ClickUp"],
  ["teams", "Microsoft Teams"],
  ["outlook-email", "Outlook Mail"],
  ["monday-com", "monday.com"],
  ["mongodb", "MongoDB"],
  ["paypal", "PayPal"],
  ["posthog", "PostHog"],
  ["pagerduty", "PagerDuty"],
]);
const keywords = new Map([
  ["render", "deploy services logs"],
  ["higgsfield", "image video generation hicksfield hickfield"],
  ["google-meet", "meetings video"],
  ["google-calendar", "meetings events schedule"],
  ["google-drive", "files folders"],
  ["slack", "messages channels"],
  ["notion", "workspace pages"],
  ["gmail", "email"],
  ["canva", "design templates"],
  ["figma", "design"],
  ["sentry", "errors monitoring"],
  ["linear", "issues projects"],
]);

export const providers = ["Codex", "Claude"] as const;
export type Listings = Partial<Record<(typeof providers)[number], string[] | null>>;

function title(id: string) {
  return (
    titles.get(id) ?? id.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
  );
}

function connector(id: string) {
  return direct.get(id) ?? (shared.has(id) ? composioEndpoint : undefined);
}

export function catalog(listings: Listings) {
  const groups = providers.map((provider) => new Set(listings[provider] ?? snapshot[provider]));
  const ids = new Set([...direct.keys(), ...shared, ...groups.flatMap((group) => [...group])]);
  return [...ids].map((id) => {
    const name = title(id);
    const from = providers.filter((_, i) => groups[i]?.has(id));
    const source = connector(id);
    return {
      id,
      name,
      from,
      source,
      search: [id, name, ...from, keywords.get(id), source === composioEndpoint ? "Composio" : ""]
        .join(" ")
        .toLowerCase(),
    };
  });
}

export type Listing = ReturnType<typeof catalog>[number];

export async function addConnector(api: PluginsApi, id: string) {
  const source = connector(id);
  if (!source) throw Error("This listing has no Orbit connector.");
  const name = source === composioEndpoint ? "Composio" : title(id);
  const existing = (await api.list()).find((item) => item.kind === "mcp" && item.source === source);
  const plugin = existing ?? (await api.create({ kind: "mcp", name, source }));
  if (plugin.source !== source || plugin.kind !== "mcp") throw Error("Check the saved connector.");
  if (plugin.enabled && plugin.trusted) return plugin;
  return api.update(plugin.id, { enabled: true, trusted: true });
}
