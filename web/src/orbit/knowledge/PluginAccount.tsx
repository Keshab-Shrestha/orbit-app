import { useCallback, useEffect, useRef, useState } from "react";
import type { Plugin } from "../api";
import { useConfirmedAction } from "../voice/useConfirmedShortcut";
import { useVoiceActions } from "../voice/voiceActions";
import { Button } from "../../components/ui/button";

export const viralEndpoint = "https://app.viralexplainers.com/mcp";
export const composioEndpoint = "https://connect.composio.dev/mcp";
export const renderEndpoint = "https://mcp.render.com/mcp";
export const signedProbe = (source: string) => [
  "https://mcp.linear.app/mcp", "https://mcp.sentry.dev/mcp",
  viralEndpoint, composioEndpoint, renderEndpoint, "https://mcp.notion.com/mcp",
  "https://mcp.higgsfield.ai/mcp", "https://mcp.figma.com/mcp",
].includes(source);

export function PluginAccount({ plugin, onConnected }: { plugin: Plugin; onConnected: () => void }) {
  const renderKey = plugin.source === renderEndpoint;
  const pendingTest = useRef(false);
  const ready = plugin.enabled && plugin.trusted;
  const [text, report] = useState("Check sign-in before using account tools.");
  const invoke = useCallback(
    async (action: string) => {
      if (action === "connect") pendingTest.current = true;
      if (action === "cancel" || action === "disconnect") pendingTest.current = false;
      const bridge = window as Window & {
        __TAURI_INTERNALS__?: {
          invoke: (name: string, args: { id: string; action: string }) => Promise<string>;
        };
      };
      const result = await bridge.__TAURI_INTERNALS__
        ?.invoke("plugin_account", { action, id: plugin.id })
        .catch(() => undefined);
      const next = result || "Account service unavailable.";
      report(next);
      return next;
    },
    [plugin.id],
  );
  const waiting = [
    "Preparing sign-in",
    "Waiting for browser",
    "Verifying account",
    "Cancellation requested",
  ].includes(text);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void invoke("status"), 1500);
    return () => clearInterval(timer);
  }, [waiting, invoke]);
  const origin = plugin.source.split("/").slice(0, 3).join("/");
  const revision = JSON.stringify([plugin.id, plugin.source, plugin.enabled, plugin.trusted, text]);
  useEffect(() => {
    if (ready) void invoke("status");
  }, [invoke, ready]);
  useEffect(() => {
    if (ready && pendingTest.current && text === "Saved in Keychain" && signedProbe(plugin.source)) {
      pendingTest.current = false;
      onConnected();
    }
  }, [ready, text, plugin.source, onConnected]);
  useConfirmedAction(
    "plugin.connect",
    ["connect plugin", "reconnect plugin"],
    ready && !waiting
      ? {
          revision,
          preview: "Open the system browser to sign in to " + plugin.name + "?",
          confirm: "plugin connection",
          execute: () => invoke("connect"),
        }
      : null,
  );
  useConfirmedAction(
    "plugin.disconnect",
    ["disconnect plugin"],
    !waiting
      ? {
          revision,
          preview:
            "Delete the local credential for " +
            plugin.name +
            "? Provider access must be revoked separately.",
          confirm: "plugin disconnect",
          execute: () => invoke("disconnect"),
        }
      : null,
  );
  useVoiceActions([
    { phrases: ["check plugin account"], run: () => invoke("status") },
    ...(waiting ? [{ phrases: ["cancel plugin sign in"], run: () => invoke("cancel") }] : []),
  ]);
  return (
    <div className="space-y-2 rounded-xl border p-3 text-sm">
      <p className="font-medium">Account · {origin}</p>
      {renderKey && <p className="text-xs text-muted-foreground">Create a scoped key in Render account settings. Enter it only in the secure Mac prompt, never in chat or the server URL.</p>}
      {plugin.source === composioEndpoint && <p className="text-xs text-muted-foreground">One Composio connection can reach several apps. Authorize each service separately when requested. Only attach this connector to chats that should have access.</p>}
      <p role="status">{ready || waiting ? text : "Enable and trust this server to sign in."}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="orbit"
          variant="outline"
          disabled={!ready && !waiting}
          onClick={() => void invoke(waiting ? "cancel" : "connect")}
        >
          {waiting ? "Cancel sign-in" : renderKey ? "Save Render API key" : "Sign in with browser"}
        </Button>
        <Button
          size="orbit"
          variant="outline"
          disabled={waiting}
          onClick={() => void invoke("status")}
        >
          Check account
        </Button>
        <Button
          size="orbit"
          variant="ghost"
          disabled={waiting}
          onClick={() => {
            if (
              window.confirm(
                "Remove this credential from Keychain? Revoke provider access separately.",
              )
            )
              void invoke("disconnect");
          }}
        >
          Disconnect
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {signedProbe(plugin.source)
          ? "Orbit saves your sign-in in macOS Keychain and checks available tools after approval."
          : "The connection test checks public access only."} Disconnect before removing this server.
      </p>
    </div>
  );
}
