import { composioEndpoint, viralEndpoint } from "./PluginAccount";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { useVoiceActions } from "../voice/voiceActions";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import type { Plugin } from "../api";
import type { ServerDraft } from "./mcpForm";

type Candidate = { name: string; provider: string; source: string | null };
const catalog = [
  ["Viral Explainers", "Viral Explainers", "Video tools · Sign in with browser", viralEndpoint],
  ["Composio", "Composio", "Connect your apps · Sign in with browser", composioEndpoint],
  [
    "Shopify Dev",
    "Shopify",
    "Developer docs and schemas · Requires npx",
    "npx -y @shopify/dev-mcp",
  ],
  [
    "Supabase",
    "Supabase",
    "Read-only database · Enter a development project reference",
    "https://mcp.supabase.com/mcp",
  ],
  [
    "Higgsfield",
    "Higgsfield",
    "Image and video · Account and credits required",
    "https://mcp.higgsfield.ai/mcp",
  ],
  [
    "GitHub",
    "GitHub",
    "Repositories and issues · Account required",
    "https://api.githubcopilot.com/mcp/",
  ],
  [
    "Playwright",
    "Microsoft",
    "Browser automation · Isolated profile · Requires npx",
    "npx -y @playwright/mcp --isolated",
  ],
  ["Figma", "Figma", "Design context · Account required", "https://mcp.figma.com/mcp"],
  ["Notion", "Notion", "Workspace content · Account required", "https://mcp.notion.com/mcp"],
] as const;

export function PluginDiscovery({
  servers,
  review,
  close,
}: {
  servers: readonly Plugin[];
  review: (draft: ServerDraft) => void;
  close: () => void;
}) {
  const [query, search] = useState("");
  const [ref, project] = useState("");
  const [found, results] = useState<Candidate[]>([]);
  const [status, report] = useState("");
  const [scanning, setScanning] = useState(false);
  const generation = useRef(0);
  const scan = async () => {
    const id = ++generation.current;
    setScanning(true);
    report("Checking local provider files…");
    return (async () => {
      try {
        const bridge = (
          window as Window & {
            __TAURI_INTERNALS__?: { invoke: (name: string) => Promise<Candidate[]> };
          }
        ).__TAURI_INTERNALS__;
        if (!bridge) {
          report("Scan unavailable.");
          return "Scan unavailable.";
        }
        const list = await bridge.invoke("plugin_scan");
        if (id !== generation.current) return "Scan cancelled.";
        results(list);
        const message = list.length + " configuration entries found. No servers started.";
        report(message);
        return message;
      } catch {
        if (id === generation.current)
          report("Scan unavailable. Use Paste JSON to review a configuration.");
        return "Scan unavailable.";
      }
    })().finally(() => {
      if (id === generation.current) setScanning(false);
    });
  };
  const cancel = () => {
    generation.current++;
    setScanning(false);
    report("Scan results discarded.");
    return "Scan results discarded.";
  };
  const notice =
    "Check local Codex, Claude and OpenCode configuration for MCP servers? No commands will run.";
  useConfirmedAction(
    "plugin.scan",
    ["scan for plugins", "scan for mcp servers"],
    scanning
      ? null
      : {
          revision: "mac-files",
          preview: notice,
          confirm: "plugin scan",
          execute: scan,
        },
  );
  const items = catalog.filter((row) =>
    row.join(" ").toLowerCase().includes(query.trim().toLowerCase()),
  );
  function choose(name: string, source: string) {
    if (name === "Supabase") {
      if (!/^[a-z0-9]{20}$/.test(ref)) return "Enter the 20 character project reference first.";
      source += "?project_ref=" + ref + "&read_only=true&features=database";
    }
    if (servers.some((s) => s.source === source)) return "Already in Installed.";
    const [command, ...args] = source.split(" ");
    const remote = source.startsWith("https://");
    review({
      name,
      mode: remote ? "url" : "command",
      url: remote ? source : "",
      command: remote ? "" : (command ?? ""),
      args: remote ? "" : args.join(" "),
    });
    return "Review " + name + " on screen. Say save plugin to add it disabled.";
  }
  useVoiceActions([
    {
      phrases: ["search integrations"],
      prefix: "search integrations",
      run: (value) => {
        search(value);
        return "Searching integrations for " + value;
      },
    },
    {
      phrases: ["set supabase project"],
      prefix: "set supabase project",
      run: (value) => {
        const id = value.toLowerCase().replace(/\s/g, "");
        if (!/^[a-z0-9]{20}$/.test(id)) return "Enter a valid project reference.";
        project(id);
        return "Project reference filled in. Review it before saving.";
      },
    },
    {
      phrases: ["read integrations"],
      run: () => items.map((row) => row[0]).join(", ") || "No matches.",
    },
    {
      phrases: ["review connector"],
      prefix: "review connector",
      run: (value) => {
        const row = items.find((entry) => entry[0].toLowerCase() === value.trim().toLowerCase());
        return row ? choose(row[0], row[3]) : "Choose a listed connector.";
      },
    },
    {
      phrases: ["read detected plugins"],
      run: () =>
        found.map((r, i) => i + 1 + ". " + r.name + " in " + r.provider).join(". ") ||
        status ||
        "Scan first.",
    },
    {
      phrases: ["review detected plugin"],
      prefix: "review detected plugin",
      run: (value) => {
        const row = found[Number(value) - 1];
        return row?.source
          ? choose(row.name, row.source)
          : "Review this configuration manually with Paste JSON.";
      },
    },
    ...(scanning ? [{ phrases: ["stop scanning"], run: cancel }] : []),
  ]);
  return (
    <section className="space-y-4" aria-label="Discover integrations">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          placeholder="Search integrations…"
          aria-label="Search integrations"
          className="min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Button variant="outline" size="orbit" onClick={scanning ? cancel : () => void scan()}>
          {scanning ? "Discard scan" : "Scan this Mac"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Scan reads Codex, Claude and OpenCode settings on this Mac. Only recognized public
        configurations can be prefilled. Review credentials separately.
      </p>
      <p role="status" className="text-sm">
        {status}
      </p>
      {found.map((r, i) => (
        <div
          key={r.provider + i}
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
        >
          <span>
            {i + 1}. {r.name} · {r.provider}
          </span>
          {r.source ? (
            <button className="underline" onClick={() => report(choose(r.name, r.source!))}>
              Review
            </button>
          ) : (
            <span>Manual review required</span>
          )}
        </div>
      ))}
      {items.length === 0 && <p className="text-sm">No matching integrations. <button className="underline" onClick={() => search("")}>Clear search</button></p>}
      {[false, true].map(remote => {
        const group = items.filter(([, , , source]) => source.startsWith("https") === remote);
        return group.length ? <section key={String(remote)} className="space-y-2">
        <h2 className="text-sm font-semibold">{remote ? "Remote services" : "On this Mac"} ({group.length})</h2>
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,16rem),1fr))]">
        {group.map(([name, publisher, detail, source]) => {
          const exists = servers.some((s) => s.source === source);
          return (
            <article key={name} className="flex max-w-md flex-col gap-2 rounded-xl border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{name}</h3>
                <span className="text-xs text-muted-foreground">
                  {source.startsWith("https") ? "Remote" : "Local"}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {publisher} · {detail}
              </p>
              {name === "Supabase" && (
                <input
                  className="rounded-lg border bg-background p-2 text-sm"
                  value={ref}
                  onChange={(e) => project(e.target.value.trim())}
                  placeholder="Project reference"
                  aria-label="Supabase project reference"
                />
              )}
              <Button
                variant="outline"
                size="orbit"
                className="mt-auto self-start"
                onClick={exists ? close : () => report(choose(name, source))}
              >
                {exists ? "View installed" : "Review setup"}
              </Button>
            </article>
          );
        })}
      </div>
        </section> : null;
      })}
      <p className="text-xs text-muted-foreground">
        Shopify store administration requires separate merchant access. Remote setup saves a
        configuration. Account authorization and tool availability depend on provider support.
      </p>
    </section>
  );
}
