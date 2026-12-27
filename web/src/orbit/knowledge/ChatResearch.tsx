import { mergeResearch } from "./researchMerge";
import { useEffect, useSyncExternalStore } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useOrbitApi } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import { Switch } from "../../components/ui/switch";

type Cursor = { since: string; after: string; run: string; count: number; last?: string };
type Answer = { mergeable?:string[]; thread?: string; id: string; at: string; title?: string; body?: string };
const event = "orbit-research-status";
let warning = "";
function subscribe(notify: () => void) {
  window.addEventListener(event, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(event, notify);
    window.removeEventListener("storage", notify);
  };
}
function notify(error = "") {
  warning = error;
  window.dispatchEvent(new Event(event));
}
function useCaptureKey() {
  const env = usePrimaryEnvironmentId();
  return env ? "orbit.research.v1." + env : null;
}

export function ResearchControl() {
  const key = useCaptureKey();
  const raw = useSyncExternalStore(subscribe, () => key && localStorage.getItem(key));
  const error = useSyncExternalStore(subscribe, () => warning);
  const cursor: Cursor | null = raw ? JSON.parse(raw) : null;
  function toggle(on: boolean) {
    if (!key) return;
    if (on) {
      const since = new Date().toISOString();
      localStorage.setItem(key, JSON.stringify({ since, after: since, run: "", count: 0 }));
    } else localStorage.removeItem(key);
    notify();
  }
  const status = cursor
    ? error ||
      "On · " +
        cursor.count +
        " captured since " +
        cursor.since.slice(0, 10) +
        (cursor.last ? " · " + cursor.last : "")
    : "Off";
  useVoiceActions([
    { phrases: ["read research capture", "read chat memory status"], run: () => status },
    {
      phrases: ["pause research capture"],
      run: () => {
        toggle(false);
        return "Future research capture off.";
      },
    },
  ]);
  return (
    <div className="space-y-1.5 py-3 text-sm leading-relaxed text-muted-foreground">
        <div className="flex items-center justify-between gap-3">
          <strong className="text-foreground">Save future research</strong>
          <Switch checked={!!cursor} size="sm" onCheckedChange={toggle} aria-label="Save future research" />
        </div>
        <p>Save completed research as local notes across projects. New findings update related notes. Earlier chats are excluded.</p>
        <p role="status" className="break-words text-xs">{status}</p>
    </div>
  );
}

// The cursor is advanced only after each successful note write. A single
// writer across windows rechecks edits before appending to the original.
export function ChatResearchWriter() {
  const api = useOrbitApi();
  const key = useCaptureKey();
  useEffect(() => {
    if (!key) return;
    let stopped = false,
      busy = false;
    const write = async () => {
      const raw = localStorage.getItem(key);
      if (!raw || stopped) return;
      const cursor: Cursor = JSON.parse(raw);
      const res = await fetch("/api/rag/research", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ since: cursor.since, after: cursor.after, run: cursor.run }),
      });
      if (!res.ok) throw new Error("Research unavailable");
      const rows: Answer[] = await res.json();
      if (!Array.isArray(rows)) throw new Error("Research unavailable");

      let expected = raw;
      for (const row of rows) {
        if (stopped || localStorage.getItem(key) !== expected) return;
        if (row.title && row.body) {
          const graph = await api.brain.graph();
          const eligible = new Set(row.mergeable ?? []);
          const { node, body } = await mergeResearch(
            graph.nodes.filter((n) => eligible.has(n.id) && !/(?:^|\s)#memory\/temporary\b/i.test(n.body) && !graph.excluded?.includes(n.id)),
            row.body,
            AbortSignal.timeout(60000),
          );
          if (stopped || localStorage.getItem(key) !== expected) return;
          const provenance = {
            event: row.id,
            origin: JSON.stringify({ thread: row.thread, run: row.id }),
          };
          if (node && body === node.body) {
            await api.brain.saveNote({
              ...provenance,
              id: node.id,
              mergeFrom: node,
              title: node.title,
              body,
            });
            cursor.last = "Already saved";
          } else {
            if (node) {
              const current = (await api.brain.graph()).nodes.find((n) => n.id === node.id);
              if (!current || current.body !== node.body || current.title !== node.title) return;
            }
            if (stopped || localStorage.getItem(key) !== expected) return;
            if (node) {
              await api.brain.saveNote({
                ...provenance,
                id: node.id,
                mergeFrom: node,
                title: node.title,
                body,
              });
              cursor.last = "Updated existing note";
            } else {
              await api.brain.saveNote({ ...provenance, title: row.title, body });
              cursor.count++;
              cursor.last = "New note";
            }
          }
        }
        if (localStorage.getItem(key) !== expected) return;
        cursor.after = row.at;
        cursor.run = row.id;
        expected = JSON.stringify(cursor);
        localStorage.setItem(key, expected);
      }
      if (rows.length || warning) notify();
    };
    const sync = async () => {
      if (busy || !localStorage.getItem(key)) return;
      busy = true;
      try {
        if (navigator.locks) await navigator.locks.request(key, write);
        else await write();
      } catch {
        if (!stopped && !warning) notify("Capture unavailable · retrying automatically");
      }
      busy = false;
    };
    void sync();
    const timer = window.setInterval(() => void sync(), 12000);
    window.addEventListener(event, sync);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener(event, sync);
    };
  }, [api, key]);
  return null;
}
