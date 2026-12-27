import { useNavigate } from "@tanstack/react-router";
import { offerWorkflow } from "../automations/workflowHandoff";
import { operationRequest } from "../automations/operationFeed";
import { useEffect, useState } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { macDesktop } from "../../lib/macDefaults";

const modes = {
  observe: "Review app context and recent work without changing anything.",
  assist: "Prepare a plan for your chat. Nothing runs until you choose an execution mode.",
  supervised: "Approve each action in a Mac dialog. Opening a window pauses subsequent steps.",
  autonomous:
    "Approve once to inspect the project and save a verified report without using the screen.",
  away: "Wait for one minute of inactivity. Background steps only, with one approval and a 15-minute limit.",
};
type Mode = keyof typeof modes;
const choices = {
  inspect: "Count files and folders",
  report: "Save project report",
  note: "Create Apple note",
  reminder: "Add reminder",
  calendar: "Schedule 30 minutes",
  clipboard: "Copy text",
  finder: "Show in Finder",
  editor: "Open in VS Code",
  terminal: "Open in Terminal",
  browser: "Open research link in Safari",
};
type Kind = keyof typeof choices;
type Row = {
  id: string;
  state: string;
  at: number;
  message: string;
  mode: Mode;
  total: number;
  results: { label: string; message: string; state: string }[];
};
type History = { active?: Row; rows: Row[] };
type Bridge = { invoke: (command: string, args: { input: object }) => Promise<unknown> };
const bridge = () => (window as Window & { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
const modeKey = "orbit.mac.workflow.mode";
const button = "text-xs font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const field = "block w-full mt-1 rounded-md border bg-background/60 px-2 py-1.5 text-xs";
const change = "orbit-mac-workflow";
const refresh = () => window.dispatchEvent(new Event(change));
async function call<T>(input: object): Promise<T> {
  const native = bridge();
  if (!native) throw new Error("Use Orbit on your Mac.");
  return (await native.invoke("mac_plan", { input })) as T;
}
function defaultMode(): Mode {
  const saved = localStorage.getItem(modeKey);
  return saved && Object.hasOwn(modes, saved) ? (saved as Mode) : "assist";
}
function ModePicker({ mode, set }: { mode: Mode; set: (m: Mode) => void }) {
  return (
    <label className="block space-y-1">
      Mac workflow mode
      <select className={field} value={mode} onChange={(e) => set(e.target.value as Mode)}>
        {Object.keys(modes).map((m) => (
          <option key={m} value={m}>
            {m.slice(0, 1).toUpperCase() + m.slice(1)}
          </option>
        ))}
      </select>
      <span className="block text-muted-foreground">{modes[mode]}</span>
    </label>
  );
}

function useHistory(root?: string) {
  const [history, set] = useState<History>({ rows: [] });
  const [error, fail] = useState("");
  useEffect(() => {
    let generation = 0;
    let timer = 0;
    function load() {
      window.clearTimeout(timer);
      generation += 1;
      const id = generation;
      void call<History>({ action: "status", root })
        .then((value) => {
          if (id !== generation) return;
          set(value);
          fail("");
          if (value.active) timer = window.setTimeout(load, 1200);
        })
        .catch(() => {
          if (id === generation) fail("Mac history unavailable.");
        });
    }
    load();
    window.addEventListener(change, load);
    window.addEventListener("focus", load);
    return () => {
      generation += 1;
      window.clearTimeout(timer);
      window.removeEventListener(change, load);
      window.removeEventListener("focus", load);
    };
  }, [root]);
  return { history, error };
}
function Receipts({
  history,
  resume,
  insert,
}: {
  history: History;
  resume?: ((id: string) => void) | undefined;
  insert?: ((text: string) => boolean) | undefined;
}) {
  const [notice, set] = useState("");
  const { active, rows } = history;
  return (
    <>
      {active && (
        <div role="status" className="space-y-1">
          <p>
            Mac workflow · {active.results.length}/{active.total} · {active.message}
          </p>
          <progress className="w-full" max={active.total} value={active.results.length} />
          <button
            type="button"
            className={button}
            onClick={() =>
              void call({ action: "stop", id: active.id })
                .then(() => set("Stop requested. An action already sent may finish."))
                .catch(() => set("Use Halt in the Orbit menu."))
            }
          >
            Stop remaining steps
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {rows.map((row) => (
        <details key={row.id} className="py-1">
          <summary className="cursor-pointer">
            {row.mode} · {row.state} · {row.results.length}/{row.total} ·{" "}
            {new Date(row.at).toLocaleString()}
          </summary>
          {row.results.map((r) => (
            <p key={r.label} className="py-1">
              {r.label} · {r.message}
            </p>
          ))}
          <p className="text-muted-foreground">{row.message}</p>
          <div className="flex gap-3">
            {!active && resume && row.state === "paused" && (
              <button type="button" className={button} onClick={() => resume(row.id)}>
                {paused.has(row.id) ? "Review remaining steps" : "Resume matching plan"}
              </button>
            )}
            {insert && !!row.results.length && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  if (
                    !insert(
                      [
                        "Mac workflow · " + row.state,
                        ...row.results.map((r) => r.label + " — " + r.message),
                      ].join("\n"),
                    )
                  )
                    set("Could not update this draft.");
                }}
              >
                Add receipts to draft
              </button>
            )}
          </div>
        </details>
      ))}
    </>
  );
}
function HistoryPanel({ settings }: { settings: boolean }) {
  const [mode, set] = useState(defaultMode);
  const { history, error } = useHistory();
  if (!settings && !history.active && !history.rows.length) return null;
  return (
    <div className="space-y-2 text-xs">
      {settings && (
        <>
          <ModePicker
            mode={mode}
            set={(m) => {
              localStorage.setItem(modeKey, m);
              set(m);
            }}
          />
          <p className="text-muted-foreground">
            Default for new project workflows. Each run requires approval. Chat computer control has
            its own switch and permissions.
          </p>
        </>
      )}
      <details open={!!history.active}>
        <summary className="cursor-pointer">
          Mac workflow activity{history.active ? " · " + history.active.state : ""}
        </summary>
        <Receipts history={history} />
        {error || (!history.rows.length && "No recent Mac workflows.")}
      </details>
    </div>
  );
}
export function MacHistory({ settings = false }: { settings?: boolean }) {
  return macDesktop && bridge()?.invoke ? <HistoryPanel settings={settings} /> : null;
}

type Draft = {
  root: string;
  mode: Mode;
  steps: Kind[];
  text: string;
  link: string;
  calendar: string;
  when: number;
};
const paused = new Map<string, Draft>();
function rememberPaused(id: string, draft: Draft) {
  paused.set(id, draft);
  if (paused.size > 10) paused.delete(paused.keys().next().value!);
  window.setTimeout(() => {
    if (paused.get(id) === draft) paused.delete(id);
  }, 900000);
}
type Batch = { operation?: { id: string; revision: number } | undefined };
type Props = Batch & {
  project: string;
  root: string;
  seed: string;
  insert?: ((text: string) => boolean) | undefined;
};
export function ProjectMacWorkflow({
  project,
  environment,
  seed,
  operation,
}: Batch & {
  project: string;
  environment: string;
  seed: string;
}) {
  const primary = usePrimaryEnvironmentId();
  const root = useProjects().find(
    (p) => p.environmentId === primary && p.id === project && !p.archivedAt,
  )?.workspaceRoot;
  return primary === environment && root ? (
    <MacWorkflow project={project} key={root} operation={operation} root={root} seed={seed} />
  ) : null;
}
export function MacWorkflow(props: Props) {
  const [open, set] = useState(false);
  if (!macDesktop || !bridge()?.invoke || !props.root.startsWith("/")) return null;
  return (
    <details className="text-xs" onToggle={(e) => set(e.currentTarget.open)}>
      <summary className="cursor-pointer">Mac workflow</summary>
      {open && <Editor {...props} />}
    </details>
  );
}
function Editor({ root, seed, insert, project, operation }: Props) {
  const navigate = useNavigate();
  const environment = usePrimaryEnvironmentId();
  const [mode, setMode] = useState(defaultMode);
  const [steps, select] = useState<Kind[]>(["inspect", "report"]);
  const [text, write] = useState(seed.slice(0, 1000));
  const [link, url] = useState(seed.match(/https:\/\/[^\s]+/)?.[0] ?? "");
  const [calendar, name] = useState("");
  const [when, time] = useState("");
  const [notice, set] = useState("");
  const [busy, wait] = useState(false);
  const { history, error } = useHistory(root);
  const limited = mode === "autonomous" || mode === "away";
  const timed = steps.includes("calendar") || steps.includes("reminder");
  const prepared = steps.map((step, i) => String(i + 1) + ". " + choices[step]).join("\n");
  const plan = {
    root,
    mode,
    steps,
    text,
    link: steps.includes("browser") ? link : "",
    calendar: steps.includes("calendar") ? calendar : "",
    when: timed && when ? Date.parse(when) : 0,
  };
  async function checkOutputs() {
    if (!operation || busy) return;
    wait(true);
    try {
      const r = await operationRequest<{
        checked: number;
        matched: number;
        missing: number;
        changed: number;
        unknown: number;
      }>({ action: "checkOutputs", ...operation });
      const summary =
        "Outputs checked " +
        new Date(r.checked).toLocaleString() +
        " · " +
        r.matched +
        " unchanged · " +
        r.changed +
        " changed · " +
        r.missing +
        " missing · " +
        r.unknown +
        " unconfirmed";
      set(summary);
      write((t) => t.split("\nOutputs checked ")[0] + "\n" + summary);
    } catch (e) {
      set(String(e));
    }
    wait(false);
  }

  async function run(id?: string, request: Draft = plan) {
    if (busy || history.active) return;
    wait(true);
    set("");
    const timer = window.setTimeout(refresh, 250);
    try {
      const row = await call<Row>({ ...request, action: id ? "resume" : "start", id });
      if (row.state === "paused") rememberPaused(row.id, request);
      else paused.delete(row.id);
      set(row.message);
    } catch (e) {
      set(String(e));
    }
    window.clearTimeout(timer);
    wait(false);
    refresh();
  }
  function resume(id: string) {
    const draft = paused.get(id);
    if (!draft || draft.root !== root) {
      if (mode === "assist") {
        set("Choose the original mode and restore the plan first.");
        return;
      }
      void run(id);
      return;
    }
    setMode(draft.mode);
    select(draft.steps);
    write(draft.text);
    url(draft.link);
    name(draft.calendar);
    const date = new Date(draft.when);
    time(
      draft.when
        ? new Date(draft.when - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
        : "",
    );
    if (mode !== draft.mode) {
      set(
        "Restored the paused workflow. Review the steps and choose Review remaining steps again to continue.",
      );
      return;
    }
    void run(id, draft);
  }
  return (
    <div className="space-y-2 pt-2">
      <fieldset disabled={busy || !!history.active} className="space-y-2">
        <ModePicker
          mode={mode}
          set={(m) => {
            setMode(m);
            set("");
            if (m === "away" || m === "autonomous")
              select((s) => s.filter((k) => k === "inspect" || k === "report"));
          }}
        />
        {mode !== "observe" && (
          <>
            <p className="break-all text-muted-foreground">{root}</p>
            {operation && (
              <button type="button" className={button} onClick={() => void checkOutputs()}>
                Recheck completed files and add results
              </button>
            )}
            <div className="grid grid-cols-2 gap-1">
              {(Object.keys(choices) as Kind[])
                .filter((k) => !limited || k === "inspect" || k === "report")
                .map((k) => (
                  <label key={k} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={steps.includes(k)}
                      onChange={() =>
                        select((s) => (s.includes(k) ? s.filter((v) => v !== k) : [...s, k]))
                      }
                    />
                    {choices[k]}
                  </label>
                ))}
            </div>
            <label className="block">
              {timed ? "Title (also used for other text steps)" : "Report or item text"}
              <textarea
                className={field}
                rows={3}
                value={text}
                maxLength={timed ? 200 : 1000}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            {timed && (
              <label>
                Local time
                <input
                  type="datetime-local"
                  className={field}
                  value={when}
                  onChange={(e) => time(e.target.value)}
                />
              </label>
            )}
            {steps.includes("calendar") && (
              <label>
                Calendar name
                <input className={field} value={calendar} onChange={(e) => name(e.target.value)} />
              </label>
            )}
            {steps.includes("browser") && (
              <label>
                Research link
                <input
                  className={field}
                  type="url"
                  value={link}
                  onChange={(e) => url(e.target.value)}
                />
              </label>
            )}
            <p className="whitespace-pre-line">{prepared}</p>
            {mode === "assist" && environment && (
              <button
                type="button"
                className={button + " mr-3"}
                disabled={!text || !steps.length}
                onClick={() => {
                  const parts = [
                    "Research the project request using permitted read-only sources. Identify evidence, constraints and missing work. " +
                      JSON.stringify([text, plan.link]),
                    "Prepare the report and recommended actions. Use the prior evidence. Do not change apps or files, send messages or operate the desktop. Requested steps: " +
                      prepared,
                    "Independently verify the report against the source material. Flag unresolved issues for review. Leave all changes to the owner.",
                  ];
                  offerWorkflow({
                    environment,
                    project,
                    name: "Mac workflow review",
                    text: parts.join("\n"),
                    parts,
                  });
                  void navigate({ to: "/orbit/automations", search: { tab: "workflows" } });
                }}
              >
                Draft agent workflow
              </button>
            )}
            {mode === "assist" ? (
              insert && (
                <button
                  className={button}
                  disabled={!steps.length}
                  type="button"
                  onClick={() => {
                    if (
                      !insert(
                        [
                          "Review this Mac workflow. Do not execute it.",
                          prepared,
                          text,
                          plan.link,
                          plan.calendar,
                          timed ? when : "",
                        ]
                          .filter(Boolean)
                          .join("\n"),
                      )
                    )
                      set("Could not update this draft.");
                  }}
                >
                  Add plan to draft
                </button>
              )
            ) : (
              <button
                className={button}
                type="button"
                disabled={!steps.length}
                onClick={() => void run()}
              >
                Review and run
              </button>
            )}
          </>
        )}
      </fieldset>
      {(error || notice) && <p role="status">{error || notice}</p>}
      <Receipts
        history={history}
        insert={insert}
        resume={mode === "observe" ? undefined : resume}
      />
    </div>
  );
}
