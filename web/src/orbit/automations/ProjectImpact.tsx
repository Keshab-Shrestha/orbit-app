import { useEffect, useId, useState } from "react";
import type { ProjectImpact } from "@orbit/shared/operation";
import { operationRequest } from "./operationFeed";

const action =
  "rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50";
export function ImpactReport({ report }: { report: ProjectImpact }) {
  if (report.unavailable) return <p role="status">{report.unavailable}</p>;
  return (
    <div className="grid min-w-0 gap-1.5 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <div className="text-muted-foreground">
        {report.files} files · {report.folders} folders · {report.total} tracked results
      </div>
      {!!report.writers.length && (
        <div role="status" className="font-medium">
          Active or reserved outputs
          {report.writers.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      )}
      {report.affected.length > 0 ? (
        <div className="grid max-h-52 gap-1.5 overflow-y-auto">
          {report.affected.map((row, i) => (
            <div key={i}>
              <p className="font-medium">
                {row.path}
                {row.stale ? " · Recheck required" : row.active ? " · In use" : ""}
              </p>
              {row.owner && <p>{row.owner}</p>}
              <p className="text-muted-foreground">
                {row.inferred ? "Possible link · " : ""}
                {row.via}
              </p>
              {row.inputs?.map((s, n) => (
                <p key={n} className="text-muted-foreground">
                  {s.inferred ? "Likely input" : "Input"} · {s.path} · {s.via}
                </p>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <p>No changes found in the mapped evidence.</p>
      )}
      {report.unaffected > 0 && (
        <p>
          {report.unaffected} results outside this change still match their saved files and inputs.
        </p>
      )}
      {report.partial && (
        <p>Coverage is partial. Recheck outputs more broadly and inspect unresolved links.</p>
      )}
      {report.truncated && (
        <p>Showing a limited set of results. Narrow the selection for more detail.</p>
      )}
      {report.checks.length > 0 && (
        <details>
          <summary className="cursor-pointer">Suggested checks · {report.checks.length}</summary>
          <div className="max-h-32 overflow-y-auto">
            {report.checks.map((c, i) => (
              <p key={i}>
                <code>{c.command}</code> · {c.via}
                {c.inferred ? " · inferred" : ""}
              </p>
            ))}
          </div>
          <p className="text-muted-foreground">Suggestions only. No commands run.</p>
        </details>
      )}
    </div>
  );
}

export function ChangeImpact({ project }: { project: string }) {
  const [open, setOpen] = useState(false);
  const [paths, setPaths] = useState<string[]>([]);
  const [value, setValue] = useState("");
  const [report, setReport] = useState<ProjectImpact>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const list = useId();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    setReport(undefined);
    setError("");
    const refresh = async () => {
      if (!document.hidden) {
        try {
          const data = await operationRequest<ProjectImpact>(
            { action: "impact", project, paths },
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setReport(data);
          setError("");
        } catch (cause) {
          if (controller.signal.aborted) return;
          setReport(undefined);
          setError(cause instanceof Error ? cause.message : "Could not read this project.");
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 20000);
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, project, paths, version]);
  const add = () => {
    const name = value.trim().replace(/^\.\//, "");
    if (!name || paths.length >= 100) return;
    if (!paths.includes(name)) setPaths([...paths, name]);
    setValue("");
  };
  const matches = report?.paths
    .filter((p) => p.toLowerCase().includes(value.toLowerCase()))
    .slice(0, 60);
  return (
    <details
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="grid min-w-0 gap-2 text-xs"
    >
      <summary className="cursor-pointer font-medium">Change impact</summary>
      {open && (
        <div className="mt-2 grid gap-2">
          <p className="text-muted-foreground">
            Select files or folders to preview edits. Leave the list empty to see changes since
            verification.
          </p>
          <div className="flex items-end gap-1">
            <label className="grid min-w-0 flex-1 gap-1">
              Project path
              <input
                className="w-full rounded-md border border-border bg-transparent px-2 py-1"
                placeholder="src/shared.ts"
                list={list}
                value={value}
                maxLength={400}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    add();
                  }
                }}
              />
            </label>
            <datalist id={list}>
              {matches?.map((path) => (
                <option key={path} value={path} />
              ))}
            </datalist>
            <button
              type="button"
              className={action}
              disabled={!value.trim() || paths.length >= 100}
              onClick={add}
            >
              Add
            </button>
            <button type="button" className={action} onClick={() => setVersion((v) => v + 1)}>
              Refresh
            </button>
          </div>
          {!!paths.length && (
            <div className="flex flex-wrap gap-1">
              {paths.map((path) => (
                <button
                  key={path}
                  type="button"
                  className={action + " break-all"}
                  title={"Remove " + path}
                  onClick={() => setPaths(paths.filter((p) => p !== path))}
                >
                  {path} ×
                </button>
              ))}
            </div>
          )}
          {error ? (
            <p role="alert">{error}</p>
          ) : report ? (
            <ImpactReport report={report} />
          ) : (
            <p role="status">Reading project links…</p>
          )}
          <p className="text-muted-foreground">
            For explicit links, add a line like <code>Source: docs/terms.md</code> to assignment
            instructions.
          </p>
        </div>
      )}
    </details>
  );
}
