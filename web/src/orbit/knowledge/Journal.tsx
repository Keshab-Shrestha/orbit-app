import { useEffect, useState, useMemo } from "react";
import { createLiveHttp } from "../api/liveHttp";
import { useVoiceActions } from "../voice/voiceActions";
import type { GraphNode } from "./brainModel";

type Revision = {
  revision: number;
  title: string;
  body: string;
  at: number;
  reason: string;
  origin: string | null;
  private: boolean;
};
const http = createLiveHttp();
export function Journal({ node, reload }: { node: GraphNode; reload: () => void }) {
  const requested = window.location.hash.startsWith("#note-" + node.id + "~")
    ? Number(window.location.hash.split("~")[1])
    : 0;
  const [open, setOpen] = useState(!!requested);
  const [rows, setRows] = useState<Revision[]>([]);
  const [selected, setSelected] = useState(requested);
  const [pending, setPending] = useState<"restore" | "privacy" | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void http
      .request<Revision[]>("GET", "/brain/journal/" + encodeURIComponent(node.id))
      .then((r) => {
        if (active) setRows(r);
      })
      .catch(() => {
        if (active) setStatus("History unavailable");
      });
    return () => {
      active = false;
    };
  }, [node.id]);
  const insight = useMemo(() => {
    const details = new Map<string, Set<string>>();
    const labels = new Set<string>();
    const content = node.body.replace(/^Chat research · [^\n]+\n\n[^\n]+\n\n/, "");
    for (const line of content.split("\n")) {
      const field = line.match(
        /^\s*[-*#]*\s*(Decision|Project|Owner|Person|Lead|Status|Deadline|Version|Budget)\s*[:：]\s*(.+)$/i,
      );
      if (field) {
        const key = field[1]!.toLowerCase();
        const values = details.get(key) ?? new Set<string>();
        values.add(field[2]!);
        details.set(key, values);
      }
      for (const tag of line.match(
        /\b[A-Z]{2,8}\b|\b[A-Z][a-z]+[A-Z][a-zA-Z]+\b|`[^`\n]{2,36}`/g,
      ) ?? [])
        if (labels.size < 8) labels.add(tag);
    }
    return { details: [...details], labels: [...labels] };
  }, [node.body]);
  const head = rows[0];
  const row = selected ? rows.find((r) => r.revision === selected) : head;
  const label = head?.private ? "Allow chat recall" : "Exclude from chat recall";
  const describe = () => {
    setOpen(true);
    return (
      rows.length +
      " revisions. " +
      (head?.private ? "Excluded from chat recall." : "Available for chat recall.")
    );
  };
  const confirm = async () => {
    if (!head || !pending || busy) return "No pending change";
    setBusy(true);
    try {
      await http.request("POST", "/brain/journal", {
        id: node.id,
        title: node.title,
        body: "",
        head: head.revision,
        ...(pending === "restore" ? { restore: row?.revision } : { private: !head.private }),
      });
      if (pending === "privacy") setRows(rows.map((r) => ({ ...r, private: !head.private })));
      setSelected(0);
      reload();
      setStatus("Saved");
      setBusy(false);setPending(null);
      return "Saved";
    } catch {
      setStatus("Could not save. Reopen the note to check its latest revision.");
      setBusy(false);setPending(null);
      return "Change not saved.";
    }
  };
  useVoiceActions([
    {
      phrases: ["read note topics"],
      run: () =>
        [...insight.labels, ...insight.details.map(([k, v]) => k + " " + [...v].join(", "))].join(
          ". ",
        ) || "No explicit topics.",
    },
    { phrases: ["show note history", "read note history"], run: describe },
    {
      phrases: ["previous note version"],
      run: () => {
        const older = row && rows[rows.indexOf(row) + 1];
        if (!older) return "No earlier version.";
        setOpen(true);
        setPending(null);
        setSelected(older.revision);
        return older.reason + " " + new Date(older.at).toLocaleString();
      },
    },
    ...(head
      ? [
          {
            phrases: [label.toLowerCase()],
            run: () => {
              setOpen(true);
              setPending("privacy");
              return label + " for " + node.title + "? Say confirm note change.";
            },
          },
        ]
      : []),
    ...(row && row !== head
      ? [
          {
            phrases: ["restore note version"],
            run: () => {
              setPending("restore");
              return (
                "Restore revision " +
                row.revision +
                " of " +
                node.title +
                "? Say confirm note change."
              );
            },
          },
        ]
      : []),
    ...(pending
      ? [
          { phrases: ["confirm note change"], run: confirm },
          {
            phrases: ["cancel note change"],
            run: () => {
              setPending(null);
              return "Canceled";
            },
          },
        ]
      : []),
  ]);
  return (
    <div className="my-2 space-y-2 text-xs">
      {(insight.labels.length > 0 || insight.details.length > 0) && (
        <details>
          <summary>Topics and decisions</summary>
          <p className="break-words">{insight.labels.join(" · ")}</p>
          {insight.details.map(([k, v]) => (
            <p className="break-words" key={k}>
              {k} · {[...v].join(" / ")}
              {v.size > 1 && ["decision", "deadline", "budget", "status", "version"].includes(k)
                ? " · Review differing values"
                : ""}
            </p>
          ))}
        </details>
      )}
      <button
        type="button"
        className="underline"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setPending(null);
        }}
      >
        History · {rows.length}
        {head?.private ? " · Recall off" : ""}
      </button>
      {open && head && (
        <div className="grid gap-2 rounded-lg border p-2">
          <select
            aria-label="Note revision"
            value={selected || head.revision}
            onChange={(e) => {
              setSelected(Number(e.target.value));
              setPending(null);
            }}
          >
            {rows.map((r) => (
              <option key={r.revision} value={r.revision}>
                #{r.revision} · {r.reason} · {new Date(r.at).toLocaleString()}
              </option>
            ))}
          </select>
          {row ? (
            <>
              <span className="break-all">{row.origin ?? "No recorded source"}</span>
              {row !== head && (
                <>
                  <strong>{row.title}</strong>
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap">{row.body}</pre>
                  <button onClick={() => setPending("restore")}>Restore as new revision</button>
                </>
              )}
            </>
          ) : (
            <span>Cited version unavailable</span>
          )}
          <button onClick={() => setPending("privacy")}>{label}</button>
          {pending && (
            <div>
              {pending === "restore" ? "Restore revision " + row?.revision : label} for {node.title}
              ?{" "}
              <button disabled={busy} onClick={() => void confirm()}>
                Confirm
              </button>{" "}
              <button onClick={() => setPending(null)}>Cancel</button>
            </div>
          )}
        </div>
      )}
      <span role="status">{status}</span>
    </div>
  );
}
