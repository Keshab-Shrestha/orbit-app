import { PluginVersion } from "./PluginVersion";
import { PluginAccount, signedProbe } from "./PluginAccount";
import { PluginAccess } from "./PluginAccess";
import { macDesktop } from "../../lib/macDefaults";
import { openActivity } from "../overview/activity";
import { useVoiceActions } from "../voice/voiceActions";
import type { ReactNode } from "react";
import { Puzzle } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useRef,useState } from "react";

import type { Plugin } from "../api";
import { Card, Chip, Mono, StatusDot, type OrbitStatusTone } from "../ui";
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
const MAX_TOOLS = 6;

export const isUrlSource = (source: string): boolean => /^https?:\/\//.test(source);

export interface ServerCardProps {
  readonly selected?: boolean;
  readonly selector?: ReactNode;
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
export function ServerCard({ selected, selector, plugin, testing, busy, canTest = true, onEnabled, onTrusted, onTest, onRemove, onCorrectUrl }: ServerCardProps) {
  const [asking, setAsking] = useState(false);
  const trustPanel=useRef<HTMLParagraphElement>(null);
  useConfirmedAction("plugin.trust",["trust plugin"],macDesktop&&asking&&!busy&&!plugin.trusted?{
    revision:JSON.stringify(plugin),within:trustPanel,preview:"Trust "+plugin.name+" to run its server on this Mac?",confirm:"plugin trust",
    execute:()=>{setAsking(false);onTrusted(plugin,true);return "Trust update requested.";},
  }:null);
  const [expanded, expand] = useState(false);
  const tools = expanded ? plugin.tools : plugin.tools.slice(0, MAX_TOOLS);
  const showActivity = () => {
    openActivity("plugin-activity:" + plugin.id, null);
    return "Connection activity for " + plugin.name + ".";
  };
  useVoiceActions(selected && !asking ? [
    ...(macDesktop ? [{
      phrases: ["open selected plugin activity", "show this plugin activity"],
      run: showActivity,
    }] : []),
    ...(!busy && !plugin.trusted ? [{ phrases: ["review plugin trust"], run: () => {
      setAsking(true);
      return "Review the trust warning and decide on screen.";
    } }] : []),
    { phrases: ["show plugin tools", "read plugin tools"], run: () => {
      expand(true);
      return plugin.tools.length + " tools listed. " + plugin.tools.slice(0, MAX_TOOLS).join(". ") +
        (plugin.tools.length > MAX_TOOLS ? ". All tools are visible on screen." : "");
    } },
    ...(expanded ? [{ phrases: ["hide plugin tools"], run: () => { expand(false); return "Tools collapsed."; } }] : []),
  ] : []);
  const more = plugin.tools.length - tools.length;
  const needsReview = macDesktop && (!plugin.enabled || !plugin.trusted);
  const emptyMessage = () => {
    if (testing) return "Checking which tools are available…";
    if (!canTest) return "No tools listed. Orbit cannot start servers yet, so it cannot find them.";
    if (needsReview) return "Connection tests require an enabled, trusted server. Review the source before granting access.";
    if (plugin.status === "failed") return "No tools listed because the connection test failed.";
    if (plugin.status === "ready") return "The server reported no tools.";
    return "No tools listed. Test the connection to find them.";
  };
  return (
    <Card className="flex flex-col gap-3.5" data-plugin-status={plugin.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {selector}
        <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-[14px] border border-border/60 bg-background text-muted-foreground">
          <Puzzle aria-hidden="true" className="size-5" />
        </span>
        <h3 className="min-w-0 break-words text-ui-lg leading-snug font-semibold">
          {plugin.name}
        </h3>
        <Chip>{isUrlSource(plugin.source) ? "url" : "command"}</Chip>
        <span className="ml-auto flex flex-wrap items-center gap-3">
          <StatusDot tone={testing ? "live" : STATUS_TONE[plugin.status]} label={testing ? "Testing" : STATUS_WORD[plugin.status]} />
          <StatusDot
            tone={plugin.trusted ? "success" : "warn"}
            label={plugin.trusted ? "Trusted" : macDesktop?"Not trusted":"Asks before each call"}
          />
        </span>
      </div>
      <Mono className="block break-all">{plugin.source}</Mono>
      {macDesktop && onCorrectUrl && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Viral Explainers uses app.viralexplainers.com.
          <Button size="orbit" variant="outline" disabled={busy} onClick={onCorrectUrl}>Review corrected URL</Button>
        </div>
      )}
      {macDesktop && !selected && signedProbe(plugin.source) && (
        <p className="text-sm text-muted-foreground">Select this server to sign in with your browser or manage your account.</p>
      )}
      {macDesktop && selected && (signedProbe(plugin.source) || /^https:\/\/(mcp\.(supabase\.com|higgsfield\.ai|figma\.com|notion\.com)|api\.githubcopilot\.com)\/mcp(?:[/?]|$)/.test(plugin.source)) && (
        <PluginAccount key={plugin.id} plugin={plugin} onConnected={() => onTest(plugin)} />
      )}
      {macDesktop && selected && /^npx -y (@shopify\/dev-mcp(@[0-9.]+|@latest)?|@playwright\/mcp(@[0-9.]+|@latest)? --isolated)$/.test(plugin.source) &&
        <PluginVersion key={plugin.source} plugin={plugin} busy={busy || testing}/>}
      {macDesktop && selected && <PluginAccess plugin={plugin} />}
      {macDesktop && !selected && plugin.agentIds.length === 0 && <p className="text-sm text-muted-foreground">No agent access · Select this server to review permissions.</p>}
      {!testing && plugin.detail ? (
        <p
          className={`break-words text-[length:var(--orbit-text-body)] ${plugin.status === "failed" ? "text-[var(--orbit-danger)]" : "text-[var(--orbit-fg-2)]"}`}
        >
          {plugin.status === "untested" && plugin.trusted ? "Ready to test the connection." : plugin.detail}
        </p>
      ) : null}
      {plugin.tools.length > 0 ? (
        <ul aria-label="Tools" className="flex flex-wrap gap-1.5">
          {tools.map((tool) => (
            <li key={tool}>
              <Chip className="font-[family-name:var(--orbit-font-mono)]">{tool}</Chip>
            </li>
          ))}
          {plugin.tools.length > MAX_TOOLS ? (
            <li>
              <button type="button" className="text-xs underline" aria-expanded={expanded}
                onClick={() => expand(!expanded)}>{expanded ? "Show fewer" : `+${more} more`}</button>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-3)]">
          {emptyMessage()}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Switch checked={plugin.enabled} label="Enabled" disabled={busy} onChange={(next) => onEnabled(plugin, next)} />
        <Switch
          checked={plugin.trusted}
          label="Trusted"
          disabled={busy}
          onChange={(next) => (next ? setAsking(true) : onTrusted(plugin, false))}
        />
        <span className="text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] tabular-nums">
          <Link to="/orbit/agents" className="underline underline-offset-4">
            {plugin.agentIds.length === 0 ? "Used by no agent" : `Used by ${plugin.agentIds.length} ${plugin.agentIds.length === 1 ? "agent" : "agents"}`}
          </Link>
        </span>
        {macDesktop && (
          <Button size="orbit" variant="outline" aria-label={"View activity for " + plugin.name}
            onClick={showActivity}>Activity ↗</Button>
        )}
        <span className="ml-auto flex gap-1.5">
          {canTest ? (
            <Button size="orbit" variant="default" disabled={busy || testing || needsReview} onClick={() => onTest(plugin)}>
              {testing ? "Testing…" : "Test connection"}
            </Button>
          ) : null}
          <ConfirmButton label="Remove" variant="ghost" confirmLabel="Remove server" disabled={busy} onConfirm={() => onRemove(plugin)} />
        </span>
      </div>
      <Dialog
        open={asking}
        title={`Trust ${plugin.name}?`}
        onClose={() => setAsking(false)}
        footer={
          <>
            <Button size="orbit" variant="outline" onClick={() => setAsking(false)}>Keep asking</Button>
            <Button size="orbit"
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
        <p ref={trustPanel} className="text-[length:var(--orbit-text-body)] leading-5">
          {macDesktop ? "A trusted command can run code on this Mac. Check its publisher and arguments. Orbit requests separate approval for managed tool calls. Say trust plugin to review." : "A trusted server runs its tools without asking you each time. Trust only a server you wrote or read."}
        </p>
      </Dialog>
    </Card>
  );
}
