import { viralEndpoint, signedProbe } from "../knowledge/PluginAccount";
import { PluginDiscovery } from "../knowledge/PluginDiscovery";
import { openActivity } from "../overview/activity";
import type { ServerDraft } from "../knowledge/mcpForm";
import { macDesktop } from "../../lib/macDefaults";

import { PluginProbe } from "../knowledge/PluginProbe";
import { usePluginVoice } from "../knowledge/usePluginVoice";
import { useVoiceActions } from "../voice/voiceActions";
import type { ReactNode } from "react";
import { ClipboardPaste, Plus } from "lucide-react";
import { useCallback, useState } from "react";

import { useOrbitApi, useOrbitQuery, type Plugin } from "../api";
import { orbitPageMeta } from "../orbitPages";
import { Switch } from "../knowledge/controls";
import { Button } from "../../components/ui/button";
import type { ServerEntry } from "../knowledge/mcpForm";
import { ServerCard } from "../knowledge/ServerCard";
import { AddServerDialog, PasteDialog } from "../knowledge/ServerDialogs";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { OrbitPage, EmptyState, Mono, Section, LoadState } from "../ui";

const meta = orbitPageMeta("library");
const DESCRIPTION = "Manage MCP servers and choose which agents can use them.";

export function PluginsPage({
  tabs,
  match,
}: { match?: string | undefined; readonly tabs?: ReactNode } = {}) {
  const api = useOrbitApi();
  const load = useCallback(
    (client: typeof api) => Promise.all([client.plugins.list(), client.plugins.status()]),
    [],
  );
  const query = useOrbitQuery(["plugins"], load);
  const { toast, show } = useToast();
  const { busy, run } = useRun(
    useCallback((text: string) => show({ text, tone: "error" }), [show]),
  );
  const [draft, setDraft] = useState<ServerDraft>();
  const [view, setView] = useState<"discover" | "installed">();
  const [adding, setAdding] = useState(false);
  const [pasting, setPasting] = useState(false);

  const [selectedId, select] = useState<string | null>(null);
  const allPlugins = query.status === "ready" ? query.data[0] : [];
  const plugins = allPlugins.filter((p) => !match || p.id === match);
  const servers = plugins.filter((plugin) => plugin.kind === "mcp");
  const packs = plugins.filter((plugin) => plugin.kind === "skill-pack");
  const ready = query.status === "ready";
  const discover = macDesktop && !match && (view ? view === "discover" : !servers.length);
  const switchView = (next: "installed" | "discover") => {
    select(null);
    setView(next);
    return next === "discover" ? "Discover integrations." : "Installed servers.";
  };
  useVoiceActions(
    macDesktop && ready && !adding && !pasting && !match
      ? [
          {
            phrases: ["discover integrations", "discover plugins"],
            run: () => switchView("discover"),
          },
          {
            phrases: ["installed plugins", "show installed plugins"],
            run: () => switchView("installed"),
          },
        ]
      : [],
  );
  usePluginVoice(
    api.plugins,
    discover ? [] : [...servers, ...packs],
    selectedId,
    select,
    ready && query.data[1].available,
    busy !== null || adding || pasting,
    run,
  );
  useVoiceActions(
    ready && !adding && !pasting && !busy
      ? [
          {
            phrases: ["add plugin server"],
            run: () => {
              setAdding(true);
              return "Enter the server configuration on screen.";
            },
          },
          {
            phrases: ["import plugin configuration"],
            run: () => {
              setPasting(true);
              return "Paste and review the configuration on screen.";
            },
          },
        ]
      : [],
  );
  const selector = (plugin: Plugin, number: number) => (
    <Button
      id={"orbit-plugin-" + number}
      size="orbit"
      type="button"
      variant={selectedId === plugin.id ? "default" : "outline"}
      aria-pressed={selectedId === plugin.id}
      aria-label={"Select plugin " + number + ", " + plugin.name}
      onClick={() => select(plugin.id)}
    >
      {selectedId === plugin.id ? "Selected " : "Select "}
      {number}
    </Button>
  );

  const toolbar = (
    <>
      <Button size="orbit" variant="outline" onClick={() => setPasting(true)}>
        <ClipboardPaste aria-hidden="true" />
        Paste JSON
      </Button>
      <Button size="orbit" variant="default" onClick={() => setAdding(true)}>
        <Plus aria-hidden="true" />
        Add server
      </Button>
    </>
  );

  if (query.status !== "ready") {
    return (
      <OrbitPage
        title={meta.label}
        description={DESCRIPTION}
        toolbar={toolbar}
        pageId={meta.id}
        tabs={tabs}
      >
        {query.status === "loading" ? (
          <LoadState>Loading plugins…</LoadState>
        ) : (
          <EmptyState
            title="Plugins did not load"
            description={query.error.message}
            action={
              <Button size="orbit" variant="outline" onClick={query.reload}>
                Try again
              </Button>
            }
          />
        )}
      </OrbitPage>
    );
  }

  const [, engine] = query.data;
  const names = allPlugins.map((plugin) => plugin.name);

  const addAll = (entries: ReadonlyArray<ServerEntry>) =>
    run("add", async () => {
      for (const entry of entries) {
        const created = await api.plugins.create({ kind: "mcp", name: entry.name, source: entry.source });
        if (macDesktop && entries.length === 1 && signedProbe(entry.source)) select(created.id);
      }
      show({
        text:
          entries.length === 1
            ? "Server added. It is off until you turn it on."
            : `${entries.length} servers added. They are off until you turn them on.`,
      });
      setView("installed");
      return true;
    }).then((done) => done === true);
  const setEnabled = (plugin: Plugin, enabled: boolean) =>
    run(`enabled:${plugin.id}`, () => api.plugins.update(plugin.id, { enabled }));
  const test = (plugin: Plugin) =>
    run(`test:${plugin.id}`, async () => {
      const next = await api.plugins.test(plugin.id);
      show({
        text: `${plugin.name}: ${next.detail ?? next.status}`,
        tone: next.status === "failed" ? "error" : "info",
      });
    });

  return (
    <OrbitPage
      title={meta.label}
      description={DESCRIPTION}
      toolbar={toolbar}
      pageId={meta.id}
      tabs={tabs}
    >
      {macDesktop && !match && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant={discover ? "default" : "outline"}
            size="orbit"
            aria-pressed={discover}
            onClick={() => switchView("discover")}
          >
            Discover
          </Button>
          <Button
            variant={!discover ? "default" : "outline"}
            size="orbit"
            aria-pressed={!discover}
            onClick={() => switchView("installed")}
          >
            Installed · {servers.length}
          </Button>
          <Button size="orbit" variant="outline" onClick={() => openActivity("plugin-activity")}>
            Activity
          </Button>
        </div>
      )}
      {discover && (
        <PluginDiscovery
          servers={servers}
          review={(value) => {
            setDraft(value);
            setAdding(true);
          }}
          close={() => switchView("installed")}
        />
      )}
      {!discover && (
        <>
          {macDesktop && (
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span>
                Some servers report host health only. Available controls depend on the server and
                your access.
              </span>
            </div>
          )}
          {engine.available && (
            <PluginProbe
              api={api.plugins}
              servers={servers}
              busy={busy?.startsWith("test:") ?? false}
            />
          )}
          {engine.available ? null : (
            <p
              role="note"
              className="rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] px-3 py-2 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]"
            >
              Orbit cannot test servers in this build. A server that is on shows Not tested.
            </p>
          )}
          {plugins.length > 0 && (
            <p className="text-sm text-muted-foreground" role="status">
              Say “Select plugin 1”, then “Read plugin details” or “Voice help”.
            </p>
          )}
          <Section title={`MCP servers (${servers.length})`}>
            {servers.length === 0 ? (
              <EmptyState
                title="No MCP servers"
                description="An MCP server gives an agent more tools. Add one, or paste the JSON from another app."
                action={
                  macDesktop ? undefined : (
                    <Button size="orbit" variant="default" onClick={() => setAdding(true)}>
                      Add server
                    </Button>
                  )
                }
              />
            ) : (
              <ul className="flex flex-col gap-3">
                {servers.map((plugin, index) => (
                  <li key={plugin.id}>
                    <ServerCard
                      selector={selector(plugin, index + 1)}
                      selected={selectedId === plugin.id}
                      plugin={plugin}
                      testing={busy === `test:${plugin.id}`}
                      busy={busy !== null}
                      canTest={engine.available}
                      onEnabled={(item, enabled) => void setEnabled(item, enabled)}
                      onTrusted={(item, trusted) =>
                        void run(`trusted:${item.id}`, () =>
                          api.plugins.update(item.id, { trusted }),
                        )
                      }
                      onCorrectUrl={/^https:\/\/viralexplainers\.com\/mcp\/?$/.test(plugin.source) ? () => {
                        const existing = servers.find((item) => item.source === viralEndpoint);
                        if (existing) {
                          select(existing.id);
                          return;
                        }
                        setDraft({ name: "Viral Explainers (OAuth)", mode: "url", url: viralEndpoint, command: "", args: "" });
                        setAdding(true);
                      } : undefined}
                      onTest={(item) => void test(item)}
                      onRemove={(item) =>
                        void run(`remove:${item.id}`, async () => {
                          await api.plugins.remove(item.id);
                          show({ text: `${item.name} was removed.` });
                        })
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {packs.length > 0 ? (
            <Section title={`Skill packs (${packs.length})`}>
              <ul className="divide-y divide-[var(--orbit-border)] rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)]">
                {packs.map((pack, index) => (
                  <li
                    key={pack.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5"
                  >
                    {selector(pack, servers.length + index + 1)}
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="break-words text-[length:var(--orbit-text-body)] font-semibold">
                        {pack.name}
                      </p>
                      <Mono className="block break-all">{pack.source}</Mono>
                    </div>
                    <Switch
                      checked={pack.enabled}
                      label="Enabled"
                      disabled={busy !== null}
                      onChange={(enabled) => void setEnabled(pack, enabled)}
                    />
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </>
      )}
      <AddServerDialog
        key={draft?.name ?? "custom"}
        initial={draft}
        open={adding}
        existingNames={names}
        busy={busy !== null}
        onAdd={(entry) => addAll([entry])}
        onClose={() => {
          setDraft(undefined);
          setAdding(false);
        }}
      />
      <PasteDialog
        open={pasting}
        existingNames={names}
        busy={busy !== null}
        onImport={addAll}
        onClose={() => setPasting(false)}
      />
      {toast}
    </OrbitPage>
  );
}
