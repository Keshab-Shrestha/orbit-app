import { LibraryItems, useLibraryRail } from "../nav/LibraryItems";
import { pluginService } from "@orbit/shared/pluginServices";
import { PluginIcon } from "../knowledge/PluginIcon";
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
import { SETTINGS_CARD } from "../../synara/panelStyles";
import { Button } from "../../components/ui/button";
import type { ServerEntry } from "../knowledge/mcpForm";
import { ServerCard } from "../knowledge/ServerCard";
import { AddServerDialog, PasteDialog } from "../knowledge/ServerDialogs";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { OrbitPage, EmptyState, Mono, Section, LoadState } from "../ui";

const meta = orbitPageMeta("library");
const DESCRIPTION = "Discover connectors here. Choose + → Browse plugins in chat or assign an installed server to an agent.";

export function PluginsPage({
  tabs,
  match,
}: { match?: string | undefined; readonly tabs?: ReactNode } = {}) {
  const rail=useLibraryRail();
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
  const connectionGroups = new Map<string, number[]>();
  servers.forEach((server, index) => {
    const keys = connectionGroups.get(server.source) ?? [];
    keys.push(index);
    connectionGroups.set(server.source, keys);
  });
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
  const focused=rail&&!discover?plugins.find(item=>item.id===selectedId):undefined;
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
      {rail && <LibraryItems label="Installed plugins" items={[...servers,...packs]} active={focused?.id}
        icon={p=><PluginIcon service={p.kind==="mcp"?pluginService(p.source):"skill-pack"} size="small"/>}
        detail={p=>!p.enabled?"Off":p.kind==="skill-pack"?"Pack":p.status==="failed"?"Failed":macDesktop&&!p.trusted?"Untrusted":p.status==="ready"?"Ready":"Untested"}
        pick={p=>{setView("installed");select(focused?.id===p.id?null:p.id)}}
        action={focused?<button type="button" className="bt-action self-start" onClick={()=>select(null)}>All plugins</button>:null}/>}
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
          close={(id) => { switchView("installed"); if (id) select(id); }}
        />
      )}
      {!discover && (
        <>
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
          {focused?.kind!=="skill-pack" && <Section title="Connections" action={servers.length ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {servers.filter(server => server.enabled && server.status === "ready" && (!macDesktop || server.trusted)).length} of {servers.length} ready
            </span>
          ) : undefined}>
            {servers.length === 0 ? (
              <EmptyState
                title="No MCP servers"
                description={macDesktop ? "Open Discover to connect a service, or add a custom server." : "Add a server or paste its configuration from another app."}
                action={
                  macDesktop ? undefined : (
                    <Button size="orbit" variant="default" onClick={() => setAdding(true)}>
                      Add server
                    </Button>
                  )
                }
              />
            ) : (
              <ul className={`${SETTINGS_CARD} divide-y divide-border/50`}>
                {[...connectionGroups.values()].map(indices => {
                  if(focused&&!indices.some(i=>servers[i]!.id===focused.id))return null;
                  const first = servers[indices[0]!]!;
                  const active = indices.find(index => servers[index]!.id === selectedId) ?? indices[0]!;
                  const plugin = servers[active]!;
                  return <li key={first.id} className="min-w-0 p-4">
                    {indices.length > 1 && <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-muted-foreground">Same server · {indices.length} connections</span>
                      {indices.map(index => <button type="button" key={servers[index]!.id}
                        className="rounded-md border px-2 py-1 aria-pressed:bg-muted" aria-pressed={active === index}
                        onClick={() => select(servers[index]!.id)}>{servers[index]!.name} · {index + 1}</button>)}
                    </div>}
                    <ServerCard
                      key={plugin.id}
                      number={active + 1}
                      onSelect={() => select(selectedId === plugin.id ? null : plugin.id)}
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
                  </li>;
                })}
              </ul>
            )}
          </Section>}

          {packs.length > 0 && focused?.kind!=="mcp" ? (
            <Section title={`Skill packs (${packs.length})`}>
              <ul className={`${SETTINGS_CARD} divide-y divide-border/50`}>
                {packs.map((pack, index) => focused && focused.id!==pack.id?null:(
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
