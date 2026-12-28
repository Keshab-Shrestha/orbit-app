import { pluginMatches } from "./pluginMatch";
import { PluginIcon } from "./PluginIcon";
import { useEffect, useMemo, useState } from "react";
import { Search, ChevronRight } from "lucide-react";
import { useOrbitApi, type Plugin } from "../api";
import { Button } from "../../components/ui/button";
import { PluginAccount, composioEndpoint } from "./PluginAccount";
import { addConnector, catalog, providers, type Listing, type Listings } from "./pluginCatalog";

export function PluginDirectory({
  query,
  draft = "",
  search,
  onUse,
}: {
  draft?: string;
  query: string;
  search: (text: string) => void;
  onUse?: (plugin: Plugin, name: string) => Promise<void>;
}) {
  const { plugins } = useOrbitApi();
  const [list, setList] = useState<Listings>({});
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"All" | "Claude" | "Codex">("All");
  const [installed, setInstalled] = useState<readonly Plugin[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [active, setActive] = useState<Listing>();
  const [limit, setLimit] = useState(16);
  useEffect(() => {
    let current = true;
    const bridge = (
      window as Window & {
        __TAURI_INTERNALS__?: { invoke: (name: string, args: object) => Promise<string> };
      }
    ).__TAURI_INTERNALS__;
    async function load() {
      try {
        if (!bridge) { setLoading(false); return; }
        const result = JSON.parse(
          await bridge.invoke("plugin_account", { action: "catalog", id: "public" }),
        );
        if (current && result && typeof result === "object") setList(result);
      } catch {
        if (current) setList({});
      }
      if (current) setLoading(false);
    }
    void load();
    void plugins.list().then(
      (rows) => {
        if (current) setInstalled(rows);
      },
      () => {
        if (current) setMessage("Could not check installed plugins.");
      },
    );
    return () => {
      current = false;
    };
  }, [plugins]);
  const all = useMemo(() => catalog(list), [list]);
  const suggestions = useMemo(() => pluginMatches(all, query.trim() || draft), [all, query, draft]);
  const suggested = suggestions.filter(row => row.source && (filter === "All" || row.from.includes(filter)));
  const matches = all.filter(
    (row) =>
      (filter === "All" || row.from.includes(filter)) &&
      (suggestions.includes(row) && !!query.trim() || query
        .toLowerCase()
        .trim()
        .split(/\s+/)
        .every((term) => row.search.includes(term))),
  );
  const missing = providers.filter((p) => !list[p]);
  const sorted = matches.sort((a, b) => Number(suggestions.includes(b)) - Number(suggestions.includes(a)) ||
    Number(!!b.source) - Number(!!a.source));
  const ready = (row: Listing) =>
    installed.find((p) => p.kind === "mcp" && p.source === row.source && p.enabled && p.trusted);
  const selected = active && ready(active);

  async function add(row: Listing) {
    setBusy(true);
    setMessage("");
    try {
      const plugin = await addConnector(plugins, row.id);
      setInstalled((prev) => [plugin, ...prev.filter((p) => p.id !== plugin.id)]);
      setActive(row);
    } catch {
      setMessage(
        "Could not add this connection. Check Installed for a conflicting name or paused server.",
      );
    }
    setBusy(false);
  }
  async function test(plugin: Plugin) {
    setBusy(true);
    setMessage("Checking connection…");
    try {
      const result = await plugins.test(plugin.id);
      setInstalled(rows => rows.map(row => row.id === plugin.id ? result : row));
      setMessage(
        result.status === "ready"
          ? "Connected · " + result.tools.length + " tools"
          : (result.detail ?? "Check account permissions."),
      );
    } catch {
      setMessage("Could not check this connection.");
    }
    setBusy(false);
  }
  const notice = message && (
    <p role="status" className="text-xs text-muted-foreground">
      {message}
    </p>
  );
  if (active && selected)
    return (
      <section className="space-y-3">
        <button
          type="button"
          className="text-xs underline"
          onClick={() => {
            setActive(undefined);
            setMessage("");
          }}
        >
          Back to plugins
        </button>
        <h3 className="flex items-center gap-2 font-semibold">
          <PluginIcon service={active.id} />
          {active.name}
          {selected.source === composioEndpoint && active.id !== "composio" ? " via Composio" : ""}
        </h3>
        {active.id === "higgsfield" && (
          <p className="text-xs text-muted-foreground">
            Generating images or videos can spend your Higgsfield credits.
          </p>
        )}
        {selected.tools.length > 0 && <details className="text-xs">
          <summary className="cursor-pointer">{selected.tools.length} tools · Last check: {selected.status}</summary>
          <ul className="max-h-40 overflow-y-auto p-2">{[...new Set(selected.tools)].map(tool =>
            <li className="break-all py-0.5" key={tool}>{tool}</li>)}</ul>
        </details>}
        {selected.status === "failed" && <p className="text-xs">Check your sign-in below, then test the connection again.</p>}
        <PluginAccount
          key={selected.id}
          plugin={selected}
          onConnected={() => void test(selected)}
        />
        {notice}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="orbit"
            variant="outline"
            disabled={busy}
            onClick={() => void test(selected)}
          >
            Test connection
          </Button>
          {onUse && (
            <Button
              type="button"
              size="orbit"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onUse(selected, active.name);
                } catch {
                  setMessage(
                    "Could not attach this connector. Check its permissions and try again.",
                  );
                }
                setBusy(false);
              }}
            >
              Use in chat
            </Button>
          )}
        </div>
      </section>
    );
  return (
    <section className="overflow-hidden rounded-(--surface-radius) border border-(--surface-border) bg-card" aria-label="Plugin directory">
      <div className="space-y-3 p-(--box-padding)">
      <label className="flex items-center gap-2 rounded-lg border border-(--surface-border) bg-background px-3 py-2 focus-within:border-primary">
        <Search className="size-4 text-muted-foreground" />
        <input
          type="search"
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          aria-label="Search integrations"
          placeholder="Search plugins and connectors…"
          value={query}
          onChange={(e) => {
            search(e.target.value);
            setLimit(16);
          }}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        {(["All", ...providers] as const).map((p) => (
          <Button
            key={p}
            type="button"
            size="orbit"
            variant={filter === p ? "default" : "outline"}
            aria-pressed={filter === p}
            onClick={() => {
              setFilter(p);
              setLimit(16);
            }}
          >
            {p}
          </Button>
        ))}
        <span className="ms-auto text-xs text-muted-foreground">
          {loading
            ? "Updating…"
            : missing.length
              ? "Saved listings · " + missing.join(", ")
              : "Public catalogs updated"}
        </span>
      </div>
      {!query.trim() && draft && suggested.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 py-2 text-xs">
          <span>For this draft</span>
          {suggested.map(row =>
            <button type="button" key={row.id} className="flex items-center gap-1 rounded-md border px-2 py-1 hover:bg-muted"
              onClick={() => search(row.name)}><PluginIcon size="small" service={row.id}/>{row.name}</button>)}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Add &amp; trust enables the listed connection. Apps marked Composio share one third-party
        connector. Authorize each app separately. Access depends on your account.
      </p>
      {notice}
      {!sorted.length && <p className="text-sm">No plugins match this search.</p>}
      </div>
      <div className="max-h-[40vh] divide-y divide-(--surface-border) overflow-y-auto border-t border-(--surface-border) empty:hidden" key={query + filter}>
        {sorted.slice(0, limit).map((row) => {
          const configured = ready(row);
          return (
            <div key={row.id} className="flex items-center gap-3 px-(--box-padding) py-3">
              <PluginIcon service={row.id} />
              <div className="min-w-0 flex-1">
                <div className="break-words text-sm font-medium">{row.name}</div>
                <div className="text-xs text-muted-foreground">
                  {[
                    ...row.from,
                    row.source === composioEndpoint
                      ? "via Composio"
                      : row.source
                        ? new URL(row.source).hostname
                        : "Provider listing only",
                  ].join(" · ")}
                </div>
              </div>
              {row.source ? (
                <Button
                  type="button"
                  size="orbit"
                  variant="outline"
                  disabled={busy}
                  onClick={() => (configured ? setActive(row) : void add(row))}
                >
                  {configured
                    ? row.source === composioEndpoint
                      ? "Open Composio"
                      : "Open"
                    : "Add & trust"}
                  <ChevronRight className="size-3" />
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Unavailable in Orbit</span>
              )}
            </div>
          );
        })}
        {sorted.length > limit && (
          <Button type="button" variant="ghost" size="orbit" onClick={() => setLimit(limit + 32)}>
            More results · {sorted.length - limit} remaining
          </Button>
        )}
      </div>
    </section>
  );
}
