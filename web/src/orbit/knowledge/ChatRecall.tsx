import { ThreadId } from "@orbit/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { scopeThreadRef, scopedThreadKey } from "@orbit/client-runtime/environment";
import { openThreadFindOnQuery } from "../../components/chat/threadFindStore";
import { Link } from "@tanstack/react-router";
import { Brain } from "lucide-react";
import { useEffect, useState } from "react";
import { useVoiceActions } from "../voice/voiceActions";
import { Switch } from "../../components/ui/switch";

type Source = {
  kind?: string;
  thread?: string;
  message?: string;
  date?: string;
  version?: string;
  query?: string;
  method?: string;
  revision?: number;
  id: string;
  marker: string;
  title: string;
  supplied: boolean;
  cited: boolean;
};
type Receipt = { message: string; notes: Source[] };
async function memoryRequest(body: { enabled?: boolean; thread?: string }, signal?: AbortSignal) {
  const response = await fetch("/api/rag/chat-recall", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error("Memory unavailable");
  return (await response.json()) as { enabled: boolean; receipts: Receipt[] };
}

export function ChatRecallControl() {
  const [enabled, setEnabled] = useState<boolean>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void memoryRequest({}, abort.signal)
      .then((r) => setEnabled(r.enabled))
      .catch(() => {
        if (!abort.signal.aborted) setError(true);
      });
    return () => abort.abort();
  }, []);
  async function toggle(next: boolean) {
    setBusy(true);
    try {
      const result = await memoryRequest({ enabled: next });
      setEnabled(result.enabled);
      setError(false);
      setBusy(false);
      return result.enabled ? "Chat recall on" : "Chat recall off";
    } catch {
      setBusy(false);
      setError(true);
      return "Could not update recall";
    }
  }
  useVoiceActions([{ phrases: ["pause chat recall"], run: () => toggle(false) }]);
  return (
    <div className="space-y-1.5 py-3 text-sm leading-relaxed text-muted-foreground">
      <div className="flex items-center justify-between gap-3">
        <strong className="text-foreground">Recall notes in normal chats</strong>
        <Switch
          checked={!!enabled}
          disabled={busy || enabled === undefined}
          size="sm"
          onCheckedChange={(next) => void toggle(next)}
          aria-label="Recall notes in normal chats"
        />
      </div>
      <p>
        Orbit searches your local notes and sends up to three relevant excerpts to the chat model.
        Manual notes can apply across projects. Captured research stays in its source project. Add
        #memory/temporary to keep a note out of chat recall.
      </p>
      {error && <p role="alert">Could not reach chat recall settings.</p>}
    </div>
  );
}

export function useChatReceipts(thread: string | null, lastRun?: string, status?: string) {
  const [data, setData] = useState<{ thread: string; rows: Map<string, Source[]> }>();
  useEffect(() => {
    if (!thread || !lastRun) return;
    const abort = new AbortController();
    let timer = 0;
    async function refresh(id: string) {
      try {
        const { receipts } = await memoryRequest({ thread: id }, abort.signal);
        if (!abort.signal.aborted)
          setData({ thread: id, rows: new Map(receipts.map((r) => [r.message, r.notes])) });
      } catch {
        /* An unavailable receipt must never block the transcript. */
      }
      if (!abort.signal.aborted && (status === "running" || status === "queued"))
        timer = window.setTimeout(() => void refresh(id), 3000);
    }
    void refresh(thread);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [thread, lastRun, status]);
  return data?.thread === thread ? data.rows : undefined;
}

export function ChatRecallDetails({ notes }: { notes: Source[] | undefined }) {
  const environmentId = usePrimaryEnvironmentId();
  if (!notes?.length) return null;
  return (
    <details className="my-1 ml-auto w-fit max-w-full rounded-lg border border-border bg-background/60 text-xs">
      <summary className="cursor-pointer px-3 py-1.5 text-muted-foreground">
        <Brain aria-hidden className="mr-1 inline size-3.5" /> Memory · {notes.length} recalled ·{" "}
        {notes.filter((n) => n.supplied).length} supplied · {notes.filter((n) => n.cited).length}{" "}
        cited
      </summary>
      <div className="grid max-w-[32rem] gap-1 border-t p-2">
        {notes.map((n) => {
          const label = (
            <>
              <span className="line-clamp-2">
                {n.supplied && (
                  <strong className="mr-1 text-teal-700 dark:text-teal-300">[{n.marker}]</strong>
                )}
                {n.title}
                {n.revision ? " · revision " + n.revision : ""}
              </span>
              <span className="text-muted-foreground">
                {n.date && new Date(n.date).toLocaleDateString() + " · "}
                {n.method && n.method + " · "}
                {n.cited
                  ? "Supplied · Cited"
                  : n.supplied
                    ? "Supplied · No citation"
                    : "Recalled only"}
              </span>
            </>
          );
          const className = "grid gap-1 rounded-md px-2 py-1.5 hover:bg-muted";
          if (n.thread && environmentId) {
            const threadId = ThreadId.make(n.thread);
            return (
              <Link
                key={n.id}
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                className={className}
                onClick={() => {
                  if (n.message && n.query)
                    openThreadFindOnQuery(
                      scopedThreadKey(scopeThreadRef(environmentId, threadId)),
                      {
                        query: n.query,
                        start: { entryId: n.message, occurrence: 0 },
                      },
                    );
                }}
              >
                {label}
              </Link>
            );
          }
          if (n.kind === "fact")
            return (
              <Link key={n.id} to="/orbit/memory" search={{ tab: "facts" }} className={className}>
                {label}
              </Link>
            );
          if (n.kind)
            return (
              <div key={n.id} className={className}>
                {label}
              </div>
            );
          return (
            <Link
              key={n.id}
              to="/orbit/memory"
              search={{ tab: "brain" }}
              hash={"note-" + n.id + (n.revision ? "~" + n.revision : "")}
              className={className}
            >
              {label}
            </Link>
          );
        })}
        <p className="px-2 text-muted-foreground">
          Supplied excerpts went to the chat model. Citations are references in its answer.
        </p>
      </div>
    </details>
  );
}
