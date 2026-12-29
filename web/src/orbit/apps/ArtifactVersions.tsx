import { useEffect, useRef, useState } from "react";

import type { AppVersion, AppVersionPage, AppsApi, OrbitAppPage } from "../api";
import { Chip, ErrorLine } from "../ui";
import { Button } from "../../components/ui/button";
import { Tabs } from "../../components/ui/tabs";
import { ArtifactView } from "./ArtifactView";

const SOURCE_LABEL = { agent: "Agent", restore: "Restore", owner: "Owner" } as const;

export interface VersionsViewProps {
  readonly versions: ReadonlyArray<AppVersion>;
  /** The version the owner clicked, with its page. Null until one loads. */
  readonly selected: AppVersionPage | null;
  readonly app: Pick<OrbitAppPage, "id">;
  readonly api: AppsApi;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onSelect: (version: number) => void;
  readonly onRestore: (version: number) => void;
  /** The view of the chosen version. Starts on Preview. */
  readonly initialView?: "preview" | "code";
}

/** The list of stored versions, newest first, and a read-only look at one (ADR-151). */
export function VersionsView({ versions, selected, app, api, busy, error, onSelect, onRestore, initialView = "preview" }: VersionsViewProps) {
  const [view, setView] = useState<"preview" | "code">(initialView);
  const isCurrent = versions.find((item) => item.version === selected?.version)?.current === true;
  return (
    <div className="flex flex-1 flex-col gap-3">
      {error !== null ? <ErrorLine>{error}</ErrorLine> : null}
      <ul className="flex flex-col gap-1" aria-label="Versions">
        {versions.map((item) => (
          <li key={item.version}>
            <button
              type="button"
              aria-pressed={item.version === selected?.version}
              disabled={busy}
              onClick={() => onSelect(item.version)}
              className="flex w-full flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-left text-sm aria-pressed:bg-muted"
            >
              <span className="font-medium">{`v${item.version}`}</span>
              <span className="text-muted-foreground">{new Date(item.savedAt).toLocaleString()}</span>
              <Chip>{SOURCE_LABEL[item.source]}</Chip>
              {item.current === true ? <Chip>Current</Chip> : null}
            </button>
          </li>
        ))}
      </ul>
      {selected !== null ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              label="Version views"
              value={view}
              onChange={setView}
              items={[
                { id: "preview", label: "Preview" },
                { id: "code", label: "Code" },
              ]}
            />
            {isCurrent ? null : (
              <Button size="orbit" variant="default" className="ml-auto" disabled={busy} onClick={() => onRestore(selected.version)}>
                Restore this version
              </Button>
            )}
          </div>
          {view === "preview" ? (
            <ArtifactView
              app={{ ...selected, id: app.id }}
              api={api}
              className="min-h-[50vh] w-full flex-1 rounded-[var(--orbit-radius-md)] border border-[var(--orbit-border)] bg-white"
            />
          ) : (
            <pre className="min-h-[50vh] flex-1 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre">{selected.html}</pre>
          )}
        </>
      ) : null}
    </div>
  );
}

/** Loads the versions of one artifact. Restore makes a new version, then `onRestored` hands the new current page to the panel. */
export function ArtifactVersions({ app, api, onRestored }: { readonly app: OrbitAppPage; readonly api: AppsApi; readonly onRestored: (page: OrbitAppPage) => void }) {
  const [versions, setVersions] = useState<ReadonlyArray<AppVersion>>([]);
  const [selected, setSelected] = useState<AppVersionPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : "Something went wrong.");

  const generation = useRef(0);
  const restoring = useRef(false);
  useEffect(() => {
    let live = true;
    setSelected(null);
    setVersions([]);
    setError(null);
    setBusy(false);
    restoring.current = false;
    api.versions(app.id).then(rows => {
      if (live) setVersions(rows);
    }).catch(cause => { if (live) fail(cause); });
    return () => { live = false; generation.current++; };
  }, [api, app.id, app.version]);

  const select = (n: number) => {
    if (restoring.current) return;
    const ticket = ++generation.current;
    setError(null);
    setSelected(null);
    api.version(app.id, n).then(page => {
      if (generation.current === ticket) setSelected(page);
    }).catch(cause => { if (generation.current === ticket) fail(cause); });
  };
  const restore = async (n: number) => {
    if (restoring.current || selected?.version !== n) return;
    const ticket = ++generation.current;
    restoring.current = true;
    setBusy(true);
    setError(null);
    try {
      await api.restore(app.id, n);
      if (generation.current !== ticket) return;
      setSelected(null);
      const page = await api.page(app.id);
      if (generation.current === ticket) onRestored(page);
    } catch (cause) {
      if (generation.current === ticket) fail(cause);
    }
    if (generation.current === ticket) {
      restoring.current = false;
      setBusy(false);
    }
  };
  return <VersionsView versions={versions} selected={selected} app={app} api={api} busy={busy} error={error} onSelect={select} onRestore={(n) => void restore(n)} />;
}
