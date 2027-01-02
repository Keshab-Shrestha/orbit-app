import { PackageCheck, RefreshCw } from "lucide-react";

import { isRunning, releaseStep, runRelease, useRelease } from "../../orbit/release/useRelease";

const preview = (window as Window & { __orbitPreview?: boolean }).__orbitPreview;

export function ReleaseCenter() {
  const { data, error, waiting } = useRelease(!preview);
  if (preview) return <p>Preview profile · Quit to discard changes.</p>;
  // A downloaded app has no source to rebuild, so there is nothing to show.
  if (!data && !error) return null;
  const step = releaseStep(data);
  const running = isRunning(data);
  const blocked = waiting || running;
  const files = data?.dirty === 1 ? "1 file is" : `${data?.dirty} files are`;
  return (
    <section className="bt-panel space-y-3">
      <div className="bt-toolbar">
        <span className="flex items-center gap-2 font-medium">
          <PackageCheck size={16} />
          Rebuild Orbit
        </span>
        <button type="button" className="bt-action" disabled={waiting} onClick={() => runRelease()}>
          <RefreshCw size={13} />
          {waiting ? "Checking…" : "Refresh"}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        Make a new version from Orbit's own source. Rebuild works in the background and does not change
        the open app. Restart installs the new version. If it does not start, the earlier version comes
        back.
      </p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          {data.changes.length > 0 && (
            <div>
              <strong>New since this version</strong>
              <ul className="list-disc pl-5">
                {data.changes.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </div>
          )}
          <p role="status">
            {data.problem ||
              (step === "none" ? "You have the newest version." : data.state.phase === "installed" ? "" : data.state.note)}
          </p>
          {data.dirty > 0 && (
            <p>{files} not committed. Ask the chat that made the changes to commit them, then rebuild.</p>
          )}
          {step === "wait" && <p>Restart is available when the running work is done.</p>}
          {data.candidate && !data.compatible && (
            <p>This version changes how data is stored, so Restart is off. You can still preview it.</p>
          )}
          <div className="bt-toolbar">
            <button
              className="bt-action"
              type="button"
              disabled={blocked || data.dirty > 0 || (data.current && !data.candidate)}
              onClick={() => runRelease("prepare")}
            >
              {data.state.phase === "building" && running ? "Building…" : "Rebuild"}
            </button>
            <button
              className="bt-action"
              type="button"
              disabled={blocked || !data.candidate}
              onClick={() => runRelease("preview")}
            >
              Try preview
            </button>
            <button
              className="bt-action"
              type="button"
              disabled={blocked || step !== "restart"}
              onClick={() => runRelease("apply")}
            >
              Restart
            </button>
          </div>
          {data.installed.length > 0 && (
            <details>
              <summary className="cursor-pointer">Changes in this version</summary>
              <ul className="pl-5 list-disc">
                {data.installed.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            </details>
          )}
          <p className="text-xs text-muted-foreground">
            Source {data.head.slice(0, 8)} ·{" "}
            {data.rollback ? "Earlier version kept: " + data.rollback : "No earlier version kept"}
          </p>
        </>
      )}
    </section>
  );
}
