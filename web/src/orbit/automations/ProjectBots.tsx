import { useCallback, useEffect, useState } from "react";
import { Switch } from "../../components/ui/switch";
import { SETTINGS_CARD } from "../../synara/panelStyles";
import { Craft } from "../../sky/Craft";
import { nameHue } from "../../sky/hues";

type Row = { id: string; name: string; on: boolean; active: number; retrying: number; stopped: number };
const REFRESH_MS = 10_000;

async function request(fields: { action: "list" | "on" | "off"; project?: string }): Promise<Row[]> {
  const response = await fetch("/api/rag/project-bots", {
    signal: AbortSignal.timeout(9000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fields),
    cache: "no-store",
    redirect: "error",
  });
  const value = (await response.json().catch(() => null)) as { projects?: Row[]; error?: string } | null;
  if (!response.ok || !value?.projects) throw new Error(value?.error ?? "Project bots are not available. Check the connection to Orbit.");
  return value.projects;
}

const state = (row: Row): string =>
  [
    row.active && `${row.active} working`,
    row.retrying && `${row.retrying} will retry`,
    row.stopped && `${row.stopped} stopped`,
  ].filter(Boolean).join(" · ") || "No open team work";

/** One switch for each project. A bot tries stopped parts again, then wakes the manager. */
export function ProjectBots({ search }: { search: string }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(true);
  const send = useCallback(async (fields: Parameters<typeof request>[0]) => {
    try {
      setRows(await request(fields));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Project bots are not available.");
    }
  }, []);
  useEffect(() => {
    void send({ action: "list" });
    const timer = setInterval(() => void send({ action: "list" }), REFRESH_MS);
    return () => clearInterval(timer);
  }, [send]);

  const query = search.trim().toLowerCase();
  const busy = (row: Row) => row.on || row.active + row.retrying + row.stopped > 0;
  const found = (rows ?? []).filter((row) => row.name.toLowerCase().includes(query));
  const shown = all || query ? found : found.filter(busy);
  const quiet = query ? 0 : found.filter((row) => !busy(row)).length;
  return (
    <section aria-label="Project bots" className={SETTINGS_CARD + " min-w-0"}>
      <div className="grid gap-1 p-4 pb-3">
        <h2 className="text-sm font-medium">Project bots</h2>
        <p className="max-w-2xl text-xs text-muted-foreground">
          A bot watches the team in one project. If a part stops before it does any work, the bot tries it again, up to 3
          times. Then it wakes the manager. Each try uses tokens. Parts that already did work wait for you.
        </p>
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm">{error}</p>}
      {!rows && !error && <p className="px-4 pb-4 text-xs text-muted-foreground">Loading projects…</p>}
      {rows && !shown.length && <p className="px-4 pb-4 text-xs text-muted-foreground">{query ? "No matching projects." : "No project has open team work."}</p>}
      <ul>
        {shown.map((row) => (
          <li key={row.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 border-t border-border/60 px-4 py-2">
              <Craft kind="base" size={52} name={row.name} hue={nameHue(row.name)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{row.name}</span>
                <span className="block text-xs text-muted-foreground">{state(row)}</span>
              </span>
              <Switch
                aria-label={`Project bot for ${row.name}`}
                checked={row.on}
                onCheckedChange={(on) => void send({ action: on ? "on" : "off", project: row.id })}
              />
            </label>
          </li>
        ))}
      </ul>
      {quiet > 0 && (
        <button type="button" className="w-full border-t border-border/60 px-4 py-2.5 text-left text-xs font-medium hover:underline"
          onClick={() => setAll(!all)}>
          {all ? "Show fewer projects" : `Show ${quiet} more project${quiet === 1 ? "" : "s"}`}
        </button>
      )}
    </section>
  );
}
