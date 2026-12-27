import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AuthDiagnosticsReadScope,
  type EnvironmentId,
  type InternalWorker,
} from "@orbit/contracts";
import { useEnvironmentScope, readEnvironmentScope } from "../../state/session";
import { useVoiceActions } from "../voice/voiceActions";
import { Button } from "../../components/ui/button";
import { cancelPendingConfirmation } from "../voice/confirmation";

type Receipt = {
  id: string;
  at: number;
  area: string;
  operation: string;
  outcome: string;
  cursor: number;
};
type History = { rows: Receipt[]; cursor: number; durable: boolean };
function line(row: Receipt) {
  return [row.area, row.operation, row.outcome, new Date(row.at).toLocaleString()].join(" · ");
}
export function SharedActivity({ machine }: { machine: EnvironmentId }) {
  const allowed = useEnvironmentScope(machine, AuthDiagnosticsReadScope);
  const [history, set] = useState<History | null>(null);
  const [error, fail] = useState(false);
  const panel = useRef<HTMLDetailsElement>(null);
  const [reload, refresh] = useState(0);
  useEffect(() => {
    let seq = 0;
    let pending: AbortController | undefined;
    if (!allowed) {
      set(null);
      return;
    }
    function load() {
      pending?.abort();
      seq += 1;
      const generation = seq;
      if (document.hidden || !navigator.onLine) set(null);
      const controller = new AbortController();
      pending = controller;
      const deadline = setTimeout(() => controller.abort(), 4500);
      void fetch("/orbit/api/activity/receipts", { cache: "no-store", signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw Error("Owner unavailable");
          return (await response.json()) as History;
        })
        .finally(() => clearTimeout(deadline))
        .then((data) => {
          if (generation !== seq) return;
          if (!Array.isArray(data?.rows)) throw Error("Unsupported");
          set(data);
          fail(false);
        })
        .catch(() => {
          if (generation === seq) {
            set(null);
            fail(true);
          }
        });
    }
    load();
    const timer = setInterval(load, 5000);
    for (const event of ["online", "offline", "pageshow"]) window.addEventListener(event, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      seq += 1;
      pending?.abort();
      clearInterval(timer);
      for (const event of ["online", "offline", "pageshow"])
        window.removeEventListener(event, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [machine, allowed, reload]);
  const status = history
    ? history.rows.length + " recent" + (history.durable ? "" : " · Memory only")
    : error
      ? "Unavailable"
      : "Waiting for owner";
  const summary = () => history?.rows.slice(0, 5).map(line).join(". ") || status;
  useVoiceActions(
    allowed
      ? [
          {
            phrases: ["show shared history", "read shared history"],
            run: () => {
              if (panel.current) {
                panel.current.open = true;
                panel.current.scrollIntoView({ block: "nearest" });
              }
              return summary();
            },
          },
          {
            phrases: ["refresh shared history"],
            run: () => {
              refresh((n) => n + 1);
              return "Refreshing from the primary engine.";
            },
          },
          {
            phrases: ["close shared history"],
            run: () => {
              if (panel.current) panel.current.open = false;
              return "Shared history closed.";
            },
          },
        ]
      : [],
  );
  if (!allowed) return null;
  return (
    <details className="border-b py-2 text-xs" ref={panel}>
      <summary className="cursor-pointer font-medium">Shared history · {status}</summary>
      <p className="my-2 text-muted-foreground">
        Primary engine · Last 100 service changes across clients. An answer confirms the request
        only. Check the owning page for completion.
      </p>
      <ol className="max-h-56 divide-y overflow-auto">
        {history?.rows.map((row) => (
          <li key={row.id} className="py-2">
            <span className="font-medium">{line(row)}</span> · #{row.cursor} · {row.id.slice(0, 8)}
          </li>
        ))}
      </ol>
      <Button variant="ghost" size="xs" onClick={() => refresh((n) => n + 1)}>
        Refresh shared history
      </Button>
    </details>
  );
}

// A locator only. Each client independently resolves against a fresh authorized snapshot.
// The code carries neither a session nor a control approval.
async function locator(data: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return String(new DataView(hash).getUint32(0) % 100000000).padStart(8, "0");
}
export function WorkerHandoff({
  machine,
  item,
  rows,
  choose,
}: {
  machine: EnvironmentId;
  item: InternalWorker | undefined;
  rows: readonly InternalWorker[];
  choose: (row: InternalWorker) => string;
}) {
  return (
    <SelectionHandoff
      machine={machine}
      item={item}
      rows={rows}
      choose={choose}
      kind="worker"
      identity={(row) => [row.id, row.revision, row.mode === "process" ? row.lastStart : null]}
    />
  );
}

export function SelectionHandoff<T>({
  machine,
  item,
  rows,
  choose,
  identity,
  kind,
}: {
  machine: EnvironmentId;
  item: T | undefined;
  rows: readonly T[];
  choose: (row: T) => string;
  identity: (row: T) => unknown;
  kind: "process" | "worker";
}) {
  const command = kind === "process" ? "use process code" : "find worker code";
  const title = kind === "worker" ? "Worker" : "Process";
  const key = (row: T) => JSON.stringify([machine, kind, identity(row)]);
  const keys = rows.map(key);
  const snapshot = JSON.stringify(keys);
  const [code, change] = useState("");
  const [message, set] = useState("");
  const [shared, share] = useState("");
  const panel = useRef<HTMLDetailsElement>(null);
  const signature = item ? key(item) : "";
  const generation = useRef(0);
  useLayoutEffect(() => {
    generation.current++;
  }, [snapshot]);
  useLayoutEffect(() => {
    generation.current++;
    share("");
    set("");
    return () => {
      generation.current++;
    };
  }, [signature]);
  function show() {
    if (panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView({ block: "nearest" });
    }
  }
  async function resolve(input?: string) {
    show();
    const seq = ++generation.current;
    const digits = input
      ?.toLowerCase()
      .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine)\b/g, (word) =>
        String(
          ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"].indexOf(
            word,
          ),
        ),
      )
      .replace(/[ -]/g, "");
    if (input !== undefined && !/^\d{8}$/.test(digits ?? ""))
      return "Enter the eight digits from the other device.";

    if (!crypto.subtle) return "Handoff requires a secure connection.";
    const codes = await Promise.all(keys.map(locator));
    if (
      seq !== generation.current ||
      !readEnvironmentScope(machine, AuthDiagnosticsReadScope) ||
      document.hidden
    )
      return "Activity changed. Try again.";
    const value = digits ?? codes.find((_, i) => rows[i] === item);
    const matches = rows.filter((_, i) => codes[i] === value);
    if (!value || matches.length !== 1)
      return "No unique current match. Refresh on both devices and check the machine.";
    if (input === undefined) {
      share(value);
      return title + " code " + value.split("").join(" ");
    }
    cancelPendingConfirmation();
    change("");
    share("");
    return "Selected for inspection. " + choose(matches[0]!);
  }
  useVoiceActions([
    {
      phrases: ["show " + kind + " handoff"],
      run: () => {
        show();
        return "Select a " + kind + " to share or say " + command + " followed by eight digits.";
      },
    },
    ...(item
      ? [
          {
            phrases: ["share " + kind + " selection", "read " + kind + " code"],
            run: () => resolve(),
          },
        ]
      : []),
    {
      phrases: [command],
      prefix: command,
      run: (input) => resolve(input),
    },
  ]);
  return (
    <details ref={panel} className="border-b py-2 text-xs">
      <summary className="cursor-pointer">{title} handoff</summary>
      <p className="my-2">
        Choose this machine on the other device. A code selects a matching revision only. Approvals
        stay here. Say “{command}” followed by eight digits.
      </p>
      {item && (
        <Button size="xs" variant="outline" onClick={() => void resolve().then(set)}>
          Share {kind} selection
        </Button>
      )}
      {shared && <strong className="ml-2 tracking-widest">{shared}</strong>}
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void resolve(code).then(set);
        }}
      >
        <input
          className="min-w-0 flex-1 rounded-md border px-2"
          inputMode="numeric"
          aria-label={title + " code"}
          placeholder={"Eight-digit " + kind + " code"}
          value={code}
          onChange={(e) => change(e.target.value)}
        />
        <Button type="submit" size="xs">
          Inspect {kind}
        </Button>
      </form>
      <p role="status">{message}</p>
    </details>
  );
}
