import { runUiTask } from "~/lib/runUiTask";
import { useState, useEffect, useCallback } from "react";
import type { EnvironmentId } from "@orbit/contracts";
import { macDesktop, computerName } from "../../lib/macDefaults";

type Checkout = {
  writers: { thread: string; started: number }[];
  edits: { path: string; thread: string; active: boolean; previous: string | null }[];
  inputs: string | null;
  revision: string | null;
  head: string | null;
  branch: string | null;
  clean: boolean;
  conflicts: number;
  changes: string[];
};
async function inspect(project: string, verify: boolean, signal?: AbortSignal): Promise<Checkout> {
  const r = await fetch("/api/rag/mac-resources", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "checkout", project, verify }),
    redirect: "error",
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  if (!r.ok) throw new Error("Checkout unavailable");
  return r.json();
}
export function useCheckout(project: string, verify: boolean) {
  const [snapshot, set] = useState<{ project: string; verify: boolean; state: Checkout | null }>();
  useEffect(() => {
    if (!macDesktop) return;
    const controller = new AbortController();
    let busy = false;
    let timer: number;
    async function read() {
      if (document.hidden || busy || controller.signal.aborted) return;
      clearTimeout(timer);
      busy = true;
      const state = await inspect(project, verify, controller.signal).catch(() => null);
      busy = false;
      if (controller.signal.aborted) return;
      set({ project, verify, state });
      timer = window.setTimeout(read, verify ? 15000 : state?.writers.length ? 5000 : 30000);
    }
    void read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [project, verify]);
  return snapshot?.project === project && snapshot.verify === verify ? snapshot.state : undefined;
}

type Review = {
  revision: string;
  head: string;
  at: number;
  result: string;
  checks: string;
  skipped: string;
  recovery: string;
  backup: boolean;
};
function readHistory(key: string): Review[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter(
          (r) =>
            r &&
            typeof r.revision === "string" &&
            typeof r.head === "string" &&
            typeof r.result === "string" &&
            typeof r.checks === "string" &&
            typeof r.skipped === "string" &&
            typeof r.recovery === "string" &&
            typeof r.backup === "boolean" &&
            Number.isFinite(r.at),
        )
      : [];
  } catch {
    return [];
  }
}
export function reviewVerdict(record: Review, current: string | null) {
  if (record.revision !== current) return "Stale · checkout changed or unavailable";
  if (record.result === "Failed") return "Checks failed";
  if (record.skipped.trim() || record.result === "Skipped") return "Checks skipped";
  if (!record.checks.trim() || record.result !== "Passed") return "Checks pending";
  if (!record.backup || !record.recovery.trim()) return "Rollback unconfirmed";
  return "Owner reviewed";
}
export function ReleaseChecklist({
  project,
  environmentId,
  state,
  head,
  name,
}: {
  project: string;
  environmentId: EnvironmentId;
  state: Checkout | null | undefined;
  head: string | undefined | null;
  name: string;
}) {
  const key = JSON.stringify(["orbit.release.v1", environmentId, project]);
  const [records, update] = useState(() => readHistory(key));
  const revision = state?.revision ?? null;
  const [form, edit] = useState<Review>(
    () =>
      records.find((r) => r.revision === revision) ?? {
        revision: revision ?? "",
        head: state?.head ?? "",
        at: 0,
        result: "Pending",
        checks: "",
        skipped: "",
        recovery: "",
        backup: false,
      },
  );
  const [message, say] = useState("");
  const [busy, setBusy] = useState(false);
  const patch = useCallback((change: Partial<Review>) => {
    edit((prev) => ({ ...prev, ...change, at: 0 }));
    say("");
  }, []);
  const blocked =
    !revision ||
    !state?.head ||
    !head ||
    !state.head.startsWith(head) ||
    !!state.conflicts ||
    !!state.writers.length ||
    form.revision !== revision;
  async function save(download: boolean) {
    if (busy || blocked) return;
    setBusy(true);
    await runUiTask(
      async () => {
        const fresh = await inspect(project, true);
        if (fresh.revision !== form.revision || fresh.writers.length || fresh.conflicts) {
          say("Checkout changed or in use. Refresh before reviewing.");
          return;
        }
        const next = { ...form, at: Date.now() };
        const history = [next, ...readHistory(key)].slice(0, 30);
        localStorage.setItem(key, JSON.stringify(history));
        update(history);
        edit(next);
        say(`Saved on this ${computerName}.`);
        if (download) {
          const text = [
            name,
            fresh.branch,
            next.head,
            next.revision,
            new Date(next.at).toISOString(),
            reviewVerdict(next, fresh.revision),
            "Owner check result · " + next.result,
            "Checks · " + (next.checks || "Unknown"),
            "Skipped · " + (next.skipped || "None recorded"),
            "Rollback · " + (next.recovery || "Unknown"),
            "Backup confirmed · " + (next.backup ? "Yes" : "No"),
            "Changed files",
            ...fresh.changes,
          ].join("\n");
          const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = "release-review.txt";
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
      },
      () => say("Could not verify or save this review."),
      () => setBusy(false),
    );
  }
  return (
    <section className="space-y-2">
      <p role="status">
        {state === undefined
          ? "Reading checkout…"
          : blocked
            ? "Review unavailable · check HEAD, conflicts and active writers, then refresh Git"
            : reviewVerdict(form, revision) + " · " + revision?.slice(0, 12)}
      </p>
      <p>
        Record checks you ran on this version. Orbit keeps the last 30 saved reviews on this {computerName}.
      </p>
      <fieldset disabled={busy || blocked} className="space-y-2">
        <select
          aria-label="Owner check result"
          value={form.result}
          onChange={(e) => patch({ result: e.target.value })}
        >
          {["Pending", "Passed", "Failed", "Skipped"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        {(["checks", "skipped", "recovery"] as const).map((k, i) => (
          <label className="block" key={k}>
            {["Commands and evidence", "Skipped checks and reason", "Backup and rollback plan"][i]}
            <input
              className="mt-1 block w-full rounded border px-2 py-1"
              maxLength={2000}
              value={form[k]}
              onChange={(e) => patch({ [k]: e.target.value })}
            />
          </label>
        ))}
        <label className="block">
          <input
            type="checkbox"
            checked={form.backup}
            onChange={(e) => patch({ backup: e.target.checked })}
          />{" "}
          I confirmed a usable backup
        </label>
        <div className="bt-toolbar">
          <button type="button" className="bt-action" onClick={() => void save(false)}>
            Save review
          </button>
          <button type="button" className="bt-action" onClick={() => void save(true)}>
            Save and export review
          </button>
          {message}
        </div>
      </fieldset>
      {!!records.length && (
        <details>
          <summary>Review history · {records.length}</summary>
          {records.map((r) => (
            <details key={r.at}>
              <summary>
                {new Date(r.at).toLocaleString()} · {r.head.slice(0, 8)} ·{" "}
                {reviewVerdict(r, revision)}
              </summary>
              <p className="break-words">
                {r.result} · {r.checks} · Skipped {r.skipped || "none recorded"} · Rollback{" "}
                {r.recovery || "unknown"}
              </p>
            </details>
          ))}
        </details>
      )}
    </section>
  );
}
