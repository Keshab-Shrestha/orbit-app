import { runUiTask } from "~/lib/runUiTask";
import { useState, useEffect, useRef } from "react";
import { RefreshCw, PackageCheck } from "lucide-react";
type Action = "overview" | "prepare" | "preview" | "apply";
type Report = {
  head: string;
  installed: string[];
  changes: string[];
  rollback: string | null;
  candidate?: string;
  compatible?: boolean;
  problem?: string;
  state: { phase?: string; note?: string };
};
const preview = (window as Window & { __orbitPreview?: boolean }).__orbitPreview;

export function ReleaseCenter() {
  const [data, setData] = useState<Report>(),
    [error, report] = useState(""),
    [waiting, wait] = useState(false);
  const current = useRef(false);
  const phase = data?.state.phase;
  const running = !!phase && ["building", "installing", "preview"].includes(phase);
  async function read(action: Action = "overview") {
    if (current.current) return;
    current.current = true;
    wait(true);
    report("");
    await runUiTask(async () => {
      const bridge = (
        window as Window & {
          __TAURI_INTERNALS__?: {
            invoke: (
              name: string,
              options: { action: Action; revision: string },
            ) => Promise<Report>;
          };
        }
      ).__TAURI_INTERNALS__;
      if (!bridge) throw Error("Open the installed Mac app to manage releases.");
      const call = (what: Action) =>
        bridge.invoke("release_center", { action: what, revision: data?.head ?? "" });
      if (action !== "overview") {
        await call(action);
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
      setData(await call("overview"));
    }, (e) => {
      report(e instanceof Error ? e.message : String(e));
    }, () => {
      current.current = false;
      wait(false);
    });
  }
  useEffect(() => {
    if (!running || error) return;
    const timer = setInterval(() => {
      if (!document.hidden) void read();
    }, 5000);
    return () => clearInterval(timer);
  }, [running, error]);
  if (preview) return <p>Preview profile · Quit to discard changes.</p>;
  const same = !!data && import.meta.env.VITE_ORBIT_REVISION?.startsWith(data.head.slice(0, 8));
  return (
    <section className="bt-panel space-y-3">
      <div className="bt-toolbar">
        <span className="flex items-center gap-2 font-medium">
          <PackageCheck size={16} />
          Local updates
        </span>
        <button type="button" className="bt-action" disabled={waiting} onClick={() => read()}>
          <RefreshCw size={13} />
          {waiting ? "Checking…" : data ? "Refresh" : "Check local build"}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        Build the checked-out revision in the background. Preview uses a disposable profile.
        Installation requires an idle Mac app, a verified signature and compatible storage.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            Checkout {data.head.slice(0, 8)} · {same ? "Current version" : "Different revision"}
          </p>
          {data.changes.length > 0 && (
            <div>
              <strong>Changes since install</strong>
              <ul className="list-disc pl-5">
                {data.changes.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </div>
          )}
          {data.installed.length > 0 && (
            <details>
              <summary className="cursor-pointer">Changes in this installation</summary>
              <ul className="pl-5 list-disc">
                {data.installed.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </details>
          )}
          <p role="status">{data.problem || data.state.note}</p>
          {data.candidate && (
            <p>
              {data.candidate} ·{" "}
              {data.compatible ? "Verified and compatible" : "Preview only · storage changed"}
            </p>
          )}
          <div className="bt-toolbar">
            <button
              className="bt-action"
              type="button"
              disabled={waiting || running}
              onClick={() => read("prepare")}
            >
              Prepare build
            </button>
            <button
              className="bt-action"
              type="button"
              disabled={waiting || running || !data.candidate}
              onClick={() => read("preview")}
            >
              Try preview
            </button>
            <button
              className="bt-action"
              type="button"
              disabled={waiting || running || !data.compatible}
              onClick={() => read("apply")}
            >
              Install and restart
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {data.rollback ? "Rollback available · " + data.rollback : "No rollback saved"}.
            Successful installs keep one rollback, remove the staged app and repair existing Dock
            shortcuts.
          </p>
        </>
      )}
    </section>
  );
}
