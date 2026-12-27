import { PluginVersion } from "./PluginVersion";
import { PluginAccount, signedProbe } from "./PluginAccount";
import { PluginAccess } from "./PluginAccess";
import { macDesktop } from "../../lib/macDefaults";
import { openActivity } from "../overview/activity";
import { useVoiceActions } from "../voice/voiceActions";
import {
  Activity,
  Blocks,
  ChevronDown,
  Clapperboard,
  Cloud,
  ShieldCheck,
  ShieldAlert,
  Terminal,
  UsersRound,
  Wrench,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useId, useRef, useState } from "react";

import type { Plugin } from "../api";
import { Card, Mono, StatusDot, type OrbitStatusTone } from "../ui";
import { ConfirmButton, Switch } from "./controls";
import { Button } from "../../components/ui/button";
import { Dialog } from "./Dialog";

const STATUS_TONE: Record<Plugin["status"], OrbitStatusTone> = {
  ready: "success",
  off: "idle",
  failed: "danger",
  untested: "warn",
};
const STATUS_WORD: Record<Plugin["status"], string> = {
  ready: "Ready",
  off: "Off",
  failed: "Failed",
  untested: "Not tested",
};
const TOOL_PREVIEW_SIZE = 6;

export const isUrlSource = (source: string): boolean => /^https?:\/\//.test(source);

export interface ServerCardProps {
  readonly selected?: boolean;
  readonly number?: number;
  readonly onSelect?: () => void;
  readonly plugin: Plugin;
  readonly testing: boolean;
  readonly busy: boolean;
  /** False when Orbit cannot start a server yet: the Test button is hidden and the card says why. Default true. */
  readonly canTest?: boolean;
  readonly onEnabled: (plugin: Plugin, enabled: boolean) => void;
  readonly onTrusted: (plugin: Plugin, trusted: boolean) => void;
  readonly onCorrectUrl?: (() => void) | undefined;
  readonly onTest: (plugin: Plugin) => void;
  readonly onRemove: (plugin: Plugin) => void;
}

/** One MCP server: how it starts, its state, its tools and the switches for enabled and trusted. */
export function ServerCard({
  selected = false,
  number,
  onSelect,
  plugin,
  testing,
  busy,
  canTest = true,
  onEnabled,
  onTrusted,
  onTest,
  onRemove,
  onCorrectUrl,
}: ServerCardProps) {
  const [asking, setAsking] = useState(false);
  const trustPanel = useRef<HTMLParagraphElement>(null);
  useConfirmedAction(
    "plugin.trust",
    ["trust plugin"],
    macDesktop && asking && !busy && !plugin.trusted
      ? {
          revision: JSON.stringify(plugin),
          within: trustPanel,
          preview: "Trust " + plugin.name + " to run its server on this Mac?",
          confirm: "plugin trust",
          execute: () => {
            setAsking(false);
            onTrusted(plugin, true);
            return "Trust update requested.";
          },
        }
      : null,
  );
  const [expanded, expand] = useState(false);
  const [filter, setFilter] = useState("");
  const toolsId = useId();
  const settingsId = useId();
  const query = filter.trim().toLowerCase();
  const tools = query
    ? plugin.tools.filter((tool) => tool.toLowerCase().includes(query))
    : plugin.tools;
  const remote = isUrlSource(plugin.source);
  const host = remote && URL.canParse(plugin.source) ? new URL(plugin.source).host : "";
  const Icon = !remote
    ? Terminal
    : host === "connect.composio.dev"
      ? Blocks
      : host === "app.viralexplainers.com"
        ? Clapperboard
        : Cloud;
  const TrustIcon = plugin.trusted ? ShieldCheck : ShieldAlert;
  const agents = plugin.agentIds.length;
  const showActivity = () => {
    openActivity("plugin-activity:" + plugin.id, null);
    return "Connection activity for " + plugin.name + ".";
  };
  useVoiceActions(
    selected && !asking
      ? [
          ...(macDesktop
            ? [
                {
                  phrases: ["open selected plugin activity", "show this plugin activity"],
                  run: showActivity,
                },
              ]
            : []),
          ...(!busy && !plugin.trusted
            ? [
                {
                  phrases: ["review plugin trust"],
                  run: () => {
                    setAsking(true);
                    return "Review the trust warning and decide on screen.";
                  },
                },
              ]
            : []),
          {
            phrases: ["show plugin tools", "read plugin tools"],
            run: () => {
              setFilter("");
              expand(true);
              return (
                plugin.tools.length +
                " tools listed. " +
                plugin.tools.slice(0, TOOL_PREVIEW_SIZE).join(". ") +
                (plugin.tools.length > TOOL_PREVIEW_SIZE
                  ? ". All tools are visible on screen."
                  : "")
              );
            },
          },
          ...(expanded
            ? [
                {
                  phrases: ["hide plugin tools"],
                  run: () => {
                    expand(false);
                    return "Tools collapsed.";
                  },
                },
              ]
            : []),
        ]
      : [],
  );
  const needsReview = macDesktop && (!plugin.enabled || !plugin.trusted);
  const failed = plugin.status === "failed" && !testing;
  function statusMessage() {
    if (failed) return plugin.detail || "Connection failed.";
    if (testing || plugin.status === "off") return null;
    if (!canTest) return "Orbit cannot start servers yet.";
    if (needsReview) return "Open Manage to review trust before testing.";
    if (plugin.status === "untested") return "Test the connection to discover tools.";
    if (!plugin.tools.length) return plugin.detail || "The server reported no tools.";
    return null;
  }
  const notice = statusMessage();

  return (
    <Card className="@container flex min-w-0 flex-col gap-3" data-plugin-status={plugin.status}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-52 items-center gap-3">
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-[var(--orbit-chat-gold,var(--orbit-accent))]/20 bg-[var(--orbit-chat-gold,var(--orbit-accent))]/10 text-[var(--orbit-chat-gold,var(--orbit-accent))]">
            <Icon aria-hidden className="size-5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold leading-snug [overflow-wrap:anywhere]">
              {plugin.name}
            </h3>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">
              {host || (remote ? "Remote server" : "Local command")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StatusDot
            className="rounded-full bg-foreground/5 px-2.5 py-1 data-[tone=success]:bg-[var(--orbit-success-soft)] data-[tone=success]:text-[var(--orbit-success)] data-[tone=danger]:text-[var(--orbit-danger)]"
            tone={testing ? "live" : STATUS_TONE[plugin.status]}
            label={testing ? "Testing" : STATUS_WORD[plugin.status]}
          />
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <TrustIcon aria-hidden className="size-3.5" />
            {plugin.trusted ? "Trusted" : macDesktop ? "Not trusted" : "Asks before each call"}
          </span>
          <Switch
            checked={plugin.enabled}
            label="Enabled"
            disabled={busy}
            onChange={(next) => onEnabled(plugin, next)}
          />
        </div>
      </div>
      {notice && (
        <p
          role="status"
          className={`text-xs [overflow-wrap:anywhere] ${failed ? "text-[var(--orbit-danger)]" : "text-muted-foreground"}`}
        >
          {notice}
        </p>
      )}
      {macDesktop && onCorrectUrl && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Viral Explainers uses app.viralexplainers.com.
          <Button size="orbit" variant="outline" disabled={busy} onClick={onCorrectUrl}>
            Review corrected URL
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/60 pt-2.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={toolsId}
            disabled={!plugin.tools.length}
            className="inline-flex min-h-7 items-center gap-1.5 rounded-md enabled:hover:text-foreground disabled:cursor-default"
            onClick={() => {
              setFilter("");
              expand(!expanded);
            }}
          >
            <Wrench aria-hidden className="size-3.5" />
            {plugin.tools.length} {plugin.tools.length === 1 ? "tool" : "tools"}
            {!!plugin.tools.length && (
              <ChevronDown aria-hidden className={expanded ? "size-3.5 rotate-180" : "size-3.5"} />
            )}
          </button>
          <Link
            to="/orbit/agents"
            className="inline-flex min-h-7 items-center gap-1.5 rounded-md hover:text-foreground"
          >
            <UsersRound aria-hidden className="size-3.5" />
            {agents} {agents === 1 ? "agent" : "agents"}
          </Link>
          {macDesktop && (
            <button
              type="button"
              className="inline-flex min-h-7 items-center gap-1.5 rounded-md hover:text-foreground"
              aria-label={"View activity for " + plugin.name}
              onClick={showActivity}
            >
              <Activity aria-hidden className="size-3.5" /> Activity
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {canTest && (
            <Button
              size="orbit"
              variant="outline"
              disabled={busy || testing || needsReview}
              onClick={() => onTest(plugin)}
            >
              {testing ? "Testing…" : "Test connection"}
            </Button>
          )}
          <Button
            id={number ? "orbit-plugin-" + number : undefined}
            size="orbit"
            variant={selected ? "default" : "secondary"}
            aria-label={(selected ? "Close settings for " : "Manage ") + plugin.name}
            aria-expanded={selected}
            aria-controls={settingsId}
            onClick={onSelect}
          >
            {selected ? "Close" : "Manage"}{" "}
            <ChevronDown aria-hidden className={selected ? "rotate-180" : ""} />
          </Button>
        </div>
      </div>
      <div id={toolsId} hidden={!expanded} className="space-y-2 border-t border-border/60 pt-3">
        {expanded && (
          <>
            {plugin.tools.length > TOOL_PREVIEW_SIZE && (
              <input
                type="search"
                aria-label={"Filter tools for " + plugin.name}
                className="w-full rounded-lg border bg-background/60 px-3 py-2 text-sm"
                placeholder="Filter tools…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
            <ul
              aria-label="Tools"
              className="grid max-h-56 gap-1.5 overflow-y-auto @lg:grid-cols-2"
            >
              {tools.map((tool) => (
                <li key={tool} className="min-w-0 rounded-md bg-foreground/5 px-2.5 py-1.5">
                  <code className="block text-xs [overflow-wrap:anywhere]">{tool}</code>
                </li>
              ))}
            </ul>
            {!tools.length && (
              <p className="text-xs text-muted-foreground">
                {plugin.tools.length ? "No matching tools." : "No tools listed."}
              </p>
            )}
          </>
        )}
      </div>
      <div id={settingsId} hidden={!selected} className="space-y-3 border-t border-border/60 pt-3">
        {selected && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-52">
                <p className="mb-1 text-xs font-medium">{remote ? "Server URL" : "Command"}</p>
                <Mono className="block break-all">{plugin.source}</Mono>
              </div>
              <Switch
                checked={plugin.trusted}
                label="Trusted"
                disabled={busy}
                onChange={(next) => (next ? setAsking(true) : onTrusted(plugin, false))}
              />
            </div>
            {!failed && !testing && plugin.detail && plugin.detail !== notice && (
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {plugin.detail}
              </p>
            )}
            <div className="grid gap-3 @2xl:grid-cols-[repeat(auto-fit,minmax(18rem,1fr))]">
              {macDesktop &&
                (signedProbe(plugin.source) ||
                  /^https:\/\/(mcp\.(supabase\.com|higgsfield\.ai|figma\.com|notion\.com)|api\.githubcopilot\.com)\/mcp(?:[/?]|$)/.test(
                    plugin.source,
                  )) && (
                  <PluginAccount
                    key={plugin.id}
                    plugin={plugin}
                    onConnected={() => onTest(plugin)}
                  />
                )}
              {macDesktop &&
                /^npx -y (@shopify\/dev-mcp(@[0-9.]+|@latest)?|@playwright\/mcp(@[0-9.]+|@latest)? --isolated)$/.test(
                  plugin.source,
                ) && <PluginVersion key={plugin.source} plugin={plugin} busy={busy || testing} />}
              {macDesktop && <PluginAccess plugin={plugin} />}
            </div>
            <div className="flex justify-end border-t border-border/60 pt-2">
              <ConfirmButton
                label="Remove"
                variant="ghost"
                confirmLabel="Remove server"
                disabled={busy}
                onConfirm={() => onRemove(plugin)}
              />
            </div>
          </>
        )}
      </div>
      <Dialog
        open={asking}
        title={`Trust ${plugin.name}?`}
        onClose={() => setAsking(false)}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={() => setAsking(false)}>
              Keep asking
            </Button>
            <Button
              size="orbit"
              variant="default"
              onClick={() => {
                setAsking(false);
                onTrusted(plugin, true);
              }}
            >
              Trust this server
            </Button>
          </>
        }
      >
        <Mono className="block break-all">{plugin.source}</Mono>
        <p ref={trustPanel} className="text-[length:var(--orbit-text-body)] leading-5">
          {macDesktop
            ? "A trusted command can run code on this Mac. Check its publisher and arguments. Orbit requests separate approval for managed tool calls. Say trust plugin to review."
            : "A trusted server runs its tools without asking you each time. Trust only a server you wrote or read."}
        </p>
      </Dialog>
    </Card>
  );
}
