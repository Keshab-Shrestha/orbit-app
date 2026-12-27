import { useEffect, useState, useRef } from "react";
import { scopeProjectRef } from "@orbit/client-runtime/environment";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { macDesktop } from "../../lib/macDefaults";
import { Button } from "../../components/ui/button";

type Draft = { id: string; client: string; project: string; message: string; created: number };
async function request(input: object, signal?: AbortSignal) {
  const res = await fetch("/api/rag/companion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    redirect: "error",
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!res.ok) throw new Error("Unavailable");
  return (await res.json()) as { rows: Draft[] };
}
export function DeviceDrafts() {
  return macDesktop ? <Inbox /> : null;
}
function Inbox() {
  const env = usePrimaryEnvironmentId();
  const projects = useProjects();
  const launch = useNewThreadHandler();
  const [rows, show] = useState<Draft[]>([]);
  const [message, set] = useState("");
  const [busy, wait] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!env || busy) return;
    const controller = new AbortController();
    let fetching = false;
    const refresh = () => {
      if (document.hidden || fetching || pending.current) return;
      fetching = true;
      void request({ action: "inbox" }, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) show(data.rows);
        })
        .catch(() => {
          if (!controller.signal.aborted) show([]);
        })
        .finally(() => {
          fetching = false;
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 20000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [env, busy]);
  async function handle(row: Draft, open: boolean) {
    if (pending.current || !env) return;
    pending.current = true;
    wait(true);
    set("");
    const applyDraft = async () => {
      if (open) {
        const project = projects.find(
          (p) => p.id === row.project && p.environmentId === env && !p.archivedAt,
        );
        if (
          !project ||
          !(await launch(scopeProjectRef(env, project.id), { fresh: true, prompt: row.message }))
        )
          return set("Check the project before opening this draft.");
      }
      await request({ action: "dismiss", id: row.id });
      show((all) => all.filter((r) => r.id !== row.id));
    };
    await applyDraft()
      .catch(() => {
        set("Check the chat drafts before trying again. Nothing was sent.");
      })
      .finally(() => {
        pending.current = false;
        wait(false);
      });
  }
  if (!rows.length) return null;
  return (
    <section className="space-y-2 rounded-(--surface-radius) border bg-card p-3 text-sm">
      <h3 className="font-medium">From your iPhone · {rows.length}</h3>
      <p className="text-xs text-muted-foreground">
        Review before sending. Unopened drafts expire after seven days.
      </p>
      {rows.map((r) => (
        <details key={r.id} className="border-t pt-2">
          <summary>
            {projects.find((p) => p.id === r.project && p.environmentId === env)?.title ??
              "Project"}{" "}
            · {r.client} · {new Date(r.created).toLocaleString()}
          </summary>
          <p className="whitespace-pre-wrap break-words py-2">{r.message}</p>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => void handle(r, true)}>
              Review in chat
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => void handle(r, false)}>
              Dismiss
            </Button>
          </div>
        </details>
      ))}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
