import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEffect, useRef, useState } from "react";
import type { ProcessEntry } from "./ProcessFinder";
import { useVoiceActions } from "../voice/voiceActions";

type Change = { key: string; time: number; kind: string; title: string; from: string; to: string };

// The finder sees snapshots, not a durable job journal. A row leaving the list
// can mean a disconnect, a filter change at the owner, or a completed job.
const safeState =
  /^(?:Running|Run active|Run paused|Paused|Waiting|Stopping|Completed|Cancelled|Failed|Interrupted|Unknown|Uncertain|First seen|No longer listed|Enabled|Disabled|Queued|Needs attention|Working|Refused|Connection lost|Host unresponsive|Progress stale|Signal unverified|Restored|Recovered|Pausing|Resuming|Stopped|Ready|Listening|Speaking|Transcribing|Done|Needs-you|Approval)$/i;
const safeKind =
  /^(?:Memory|Voice|Setup|Decisions|Skills|Task|Chat|Workflow step|Service request|Worker|Automation|Plugin|Tool|Schedule|Provider|Remote job|Listener|Operation|Mac helper|Workflow|Routine|Agent|Monitor|Command|Background task)$/i;
// Persist only a bounded timeline of categories, state changes and observation times.
// Names, identifiers, credentials and request content stay out of this cache.
export function processReceipts(rows: readonly Change[]) {
  return rows.slice(0, 40).map((r, i) => {
    const kind = safeKind.test(r.kind) ? r.kind : "Process";
    return {
      key: String(i),
      time: r.time,
      kind,
      title: kind,
      from: safeState.test(r.from) ? r.from : "Other",
      to: safeState.test(r.to) ? r.to : "Other",
    };
  });
}
const historyKinds = [
  "Run", "Attempt", "Agent", "Node", "Session", "Turn", "Request", "Handoff",
  "Transfer", "Tool", "Provider", "Remote job", "Listener", "Operation", "Plugin", "Worker",
];
export function ProcessChanges({
  entries,
  machine,
  scope,
}: {
  entries: ProcessEntry[];
  machine: string;
  scope?: string | undefined;
}) {
  const storage = scope ? "orbit.processChanges.v1." + scope : null;
  const prior = useRef<Map<string, Pick<ProcessEntry, "state" | "title" | "kind">> | null>(null);
  const [changes, setChanges] = useState<Change[]>(() => {
    if (!storage) return [];
    try {
      const rows = JSON.parse(localStorage.getItem(storage) ?? "[]") as Change[];
      return processReceipts(
        rows.filter((r) => Number.isFinite(r.time) && r.time > Date.now() - 7 * 86400000),
      );
    } catch {
      return [];
    }
  });
  useEffect(() => {
    if (!storage) return;
    try {
      if (changes.length) localStorage.setItem(storage, JSON.stringify(processReceipts(changes)));
      else localStorage.removeItem(storage);
    } catch {
      /* The current session remains available when storage is disabled. */
    }
  }, [changes, storage]);
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const before = prior.current;
    const now = new Map(
      entries.map(({ key, title, state, kind }) => [key, { title, state, kind }]),
    );
    prior.current = now;
    if (!before) return;
    const delta: Change[] = [];
    const time = Date.now();
    for (const [key, row] of now) {
      const previous = before.get(key);
      if (previous?.state === row.state) continue;
      delta.push({
        key,
        time,
        kind: row.kind,
        title: row.title,
        from: previous?.state ?? "First seen",
        to: row.state,
      });
    }
    for (const [key, row] of before)
      if (!now.has(key))
        delta.push({
          key,
          time,
          kind: row.kind,
          title: row.title,
          from: row.state,
          to: "No longer listed",
        });
    if (delta.length) setChanges((old) => [...delta, ...old].slice(0, 40));
  }, [entries]);
  const primary = usePrimaryEnvironmentId();
  const local = !!scope && primary === scope;
  const [journal, setJournal] = useState<Array<{kind:string; line:string}>>([]);
  const [kind, setKind] = useState("");
  const [page, setPage] = useState(0);
  const revision = useRef(0);
  const types = Array.from(new Set(journal.map(r => r.kind))).filter(Boolean);
  const rowsFor = (type:string) => journal.filter(row => !type || row.kind === type);
  const filtered = rowsFor(kind);
  const visible = filtered.slice(page*5, page*5+5);
  function select(type:string, next:number) {
    setKind(type);
    setPage(next);
    setOpen(true);
    return rowsFor(type).slice(next*5,next*5+5).map(r=>r.line).join(". ");
  }
  async function history(category = "") {
    setOpen(true);
    const request = ++revision.current;
    try {
      const response = await fetch("/api/rag/process-history", { cache: "no-store" });
      if (!response.ok) return unavailable(request);
      const { rows } = (await response.json()) as {
        rows: Array<{ kind: string; number: number; state: string; time: number }>;
      };
      if (request !== revision.current) return "A newer history request is active.";
      const lines = rows.map(r => ({
        kind: r.kind,
        line: new Date(r.time).toLocaleString() + " · " + r.kind + " " + r.number + " · " + r.state,
      }));
      const matches = lines.filter(line => !category || line.kind === category);
      setKind(matches.length ? category : "");
      setPage(0);
      setJournal(lines.length ? lines : [{kind:"", line:"No recorded transitions in the last seven days."}]);
      if (category && !matches.length) return "No recorded " + category.toLowerCase() + " transitions. Showing all history.";
      return matches.slice(0, 5).map(r=>r.line).join(". ") || "No recorded transitions.";
    } catch {
      return unavailable(request);
    }
  }
  function unavailable(request:number) {
    if (request !== revision.current) return "A newer history request is active.";
    setKind("");
    setPage(0);
    setJournal([{kind:"",line:"Process history unavailable."}]);
    return "Process history unavailable.";
  }
  const clear = () => {
    setChanges([]);
    return "Local process changes cleared.";
  };
  const read = () =>
    changes.length
      ? [
          machine,
          ...changes.slice(0, 5).map((c) => c.kind + " " + c.title + ". " + c.from + " to " + c.to),
        ].join(". ")
      : "No changes observed since opening this finder.";
  useVoiceActions([
    ...(local
      ? [
        { phrases: ["read background history", "refresh process history"], run: () => history() },
        ...(types.length ? [{phrases:["show all process history"],run:()=>select("",0)}] : []),
        ...historyKinds.map(type => ({
          phrases: ["show " + type.toLowerCase() + " history in processes"],
          run: () => types.includes(type) ? select(type, 0) : history(type),
        })),
        ...(types.length ? [{
          phrases: ["read process history categories"],
          run: () => types.map(type => type + " " + rowsFor(type).length).join(". "),
        }] : []),
        ...(page > 0 ? [{phrases:["newer process history"],run:()=>select(kind,page-1)}] : []),
        ...((page+1)*5 < filtered.length ? [{phrases:["older process history"],run:()=>select(kind,page+1)}] : []),
      ]
      : []),
    { phrases: ["read process changes", "what changed in fleet"], run: read },
    {
      phrases: ["show process changes"],
      run: () => {
        setOpen(true);
        requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }));
        return read();
      },
    },
    {
      phrases: ["close process changes"],
      run: () => {
        setOpen(false);
        return "Closed.";
      },
    },
    { phrases: ["clear process changes"], run: clear },
  ]);
  return (
    <details
      ref={panel}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="text-xs"
    >
      <summary className="cursor-pointer py-2 font-medium">
        Process changes · {changes.length}
      </summary>
      {local && (
        <div className="my-2">
          <button className="underline" onClick={() => void history()}>
            Refresh process history
          </button>
          {journal.length > 0 && (
            <>
              <p>Up to 500 events from the last seven days. Numbers group events in this snapshot only.</p>
              {types.length > 0 && <div className="flex flex-wrap gap-1 py-2">
                {["", ...types].map(type => <button type="button" key={type} aria-pressed={kind===type}
                  title={type ? "Show "+type.toLowerCase()+" history in processes" : "Show all process history"}
                  className="rounded-md px-2 py-1 aria-pressed:bg-muted hover:underline"
                  onClick={()=>select(type,0)}>{type || "All"} · {rowsFor(type).length}</button>)}
              </div>}
              <ol className="max-h-48 overflow-auto" aria-label="Process history">
                {visible.map(({line}, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
              {filtered.length>5 && <div className="flex justify-between py-2">
                <button type="button" disabled={!page} onClick={()=>select(kind,page-1)}>Newer process history</button>
                <span>{page+1} / {Math.ceil(filtered.length/5)}</span>
                <button type="button" disabled={(page+1)*5>=filtered.length} onClick={()=>select(kind,page+1)}>Older process history</button>
              </div>}
            </>
          )}
        </div>
      )}
      <p className="text-muted-foreground">
        {storage
          ? "Observed while open. Up to 40 recent changes are saved locally without names for seven days."
          : "Observed in this finder only."}{" "}
        A missing row does not establish completion.
      </p>
      <ol className="max-h-52 divide-y overflow-auto">
        {changes.map((c, i) => (
          <li className="flex items-baseline gap-2 py-2" key={c.key + ":" + i}>
            <time className="shrink-0 tabular-nums">{new Date(c.time).toLocaleTimeString()}</time>
            <span className="min-w-0 flex-1 truncate">{c.title}</span>
            <span>
              {c.from} → {c.to}
            </span>
          </li>
        ))}
      </ol>
      {changes.length > 0 && (
        <button type="button" onClick={clear} className="py-2 underline">
          Clear process changes
        </button>
      )}
    </details>
  );
}
