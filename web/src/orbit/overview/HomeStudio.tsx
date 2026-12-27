import { OrbStudio } from "./OrbStudio";
import { StudioSidebar } from "./StudioSidebar";
import { TaskWidget } from "./TaskWidget";
import { collect, snapshot, subscribe } from "../api/studioEvidence";
import { useState, useSyncExternalStore } from "react";
import { PanelsTopLeft } from "lucide-react";
import {
  homeWidgets as widgets,
  homeExtension,
  parseHomeExtension,
  type ExtensionContribution,
} from "@orbit/contracts";
import { Button } from "../../components/ui/button";
import { Modal } from "../helpers/Modal";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { VoiceConfirmation } from "../voice/confirmation";

const manifest = {
  id: "orbit.home",
  version: 1,
  slot: "home",
  permissions: ["summary.read"],
} as const satisfies ExtensionContribution;
const legacyKey = manifest.id + ".layouts.v" + manifest.version;
const baseKey = manifest.id + ".layouts.v2";

type Widget = (typeof widgets)[number];
type Layout = Widget[];
type History = { versions: Layout[]; dates: number[]; inherited: boolean };
function read(key: string): History {
  try {
    const data = JSON.parse(
      localStorage.getItem(key) ?? localStorage.getItem(key.replace(baseKey, legacyKey)) ?? "null",
    );
    const parsed: unknown = Array.isArray(data) ? data : data?.versions;
    if (
      Array.isArray(parsed) &&
      parsed.length &&
      parsed.every(
        (list) =>
          Array.isArray(list) &&
          list.every((value) => widgets.includes(value)) &&
          new Set(list).size === list.length,
      )
    ) {
      const versions = parsed.slice(0, 10) as Layout[];
      return {
        versions,
        dates: versions.map((_, i) => (Number.isSafeInteger(data?.dates?.[i]) ? data.dates[i] : 0)),
        inherited: false,
      };
    }
  } catch {
    /* Local storage can be disabled. */
  }
  if (key !== baseKey) return { ...read(baseKey), inherited: true };
  return { versions: [["Git activity"]], dates: [0], inherited: false };
}
type Totals = {
  needsYou: number;
  held: number;
  failed: number;
  running: number;
  queued: number;
  doneToday: number;
};
function chart(tasks: Totals, bars: boolean) {
  const max = Math.max(1, tasks.running, tasks.queued, tasks.doneToday);
  return (
    <section
      aria-label={bars ? "Workload bars" : "Task totals"}
      className="grid grid-cols-3 gap-3 rounded-(--surface-radius) border bg-muted/20 p-(--box-padding)"
    >
      {(
        [
          ["Running", tasks.running],
          ["Queued", tasks.queued],
          ["Done · 24h", tasks.doneToday],
        ] as const
      ).map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">{label}</span>
          <strong className="text-lg tabular-nums">{value}</strong>
          {bars && (
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-current" style={{ width: (value / max) * 100 + "%" }} />
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
export function useHomeStudio(
  tasks: Totals,
  git: React.ReactNode,
  health: React.ReactNode,
  scope: string,
  title: string,
) {
  const key = scope ? baseKey + "." + scope : baseKey;
  const [loaded, load] = useState(key);
  const [history, setHistory] = useState(() => read(key));
  const { versions, dates, inherited } = history;
  const [suggested, selectSuggestion] = useState<Widget | null>(null);
  const [comparison, compare] = useState<ReturnType<typeof snapshot> | null>(null);
  const evidence = useSyncExternalStore(subscribe, snapshot, snapshot);
  const evidenceText =
    evidence.count +
    " changes · " +
    evidence.repeat +
    " consecutive repeats by category · " +
    evidence.problems +
    " refused or uncertain · " +
    Math.round(evidence.ms / Math.max(1, evidence.count)) +
    " ms average";
  function ignored(): string[] {
    try {
      const data = JSON.parse(localStorage.getItem(key + ".dismissed") ?? "[]");
      return Array.isArray(data) ? data.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  const [hidden, hide] = useState(ignored);
  const [draft, edit] = useState<Layout | null>(null);
  const [orb, showOrb] = useState(false);
  const [message, report] = useState("");
  const [confirmation] = useState(() => new VoiceConfirmation());
  const current = versions[0]!;
  if (loaded !== key) {
    load(key);
    showOrb(false);
    selectSuggestion(null);
    compare(null);
    setHistory(read(key));
    edit(null);
    hide(ignored());
    report("");
  }
  const revision = JSON.stringify([key, history, draft]);
  const suggestions: { widget: Widget; reason: string }[] = [];
  function offer(widget: Widget, n: number, why: string) {
    if (n > 0 && !hidden.includes(widget) && !current.includes(widget))
      suggestions.push({ widget, reason: n + " " + why });
  }
  offer(
    "Blocked agents",
    tasks.needsYou + tasks.held,
    "held or waiting for review. See who needs a decision.",
  );
  offer("Failed assignments", tasks.failed, "failed assignments. Inspect the affected work.");
  offer(
    "Worker health",
    evidence.problems >= 2 ? evidence.problems : 0,
    "uncertain or refused requests. Check worker availability. The cause is unknown.",
  );
  offer("Workload bars", tasks.queued, "queued. Compare the queue with running work.");
  suggestions.splice(3);
  const advice =
    suggestions.map((s, i) => i + 1 + ". " + s.widget + ". " + s.reason).join(" ") ||
    "Insufficient evidence for another change.";
  function dismiss(widget: Widget) {
    const next = [...new Set([...ignored(), widget])];
    try {
      localStorage.setItem(key + ".dismissed", JSON.stringify(next));
      hide(next);
      return widget + " dismissed.";
    } catch {
      return "Could not save dismissal.";
    }
  }
  function previewSuggestion(widget: Widget) {
    selectSuggestion(widget);
    return propose([...new Set([...(draft ?? current), widget])]);
  }
  function resetCounters(enabled: boolean) {
    compare(null);
    return collect(enabled);
  }
  function restore() {
    return versions[1] ? propose(versions[1]) : "No prior version.";
  }
  const describe = (list: Layout) =>
    "Live orchestration" + (list.length ? " with " + list.join(", ") : " only");
  useVoiceTarget(draft ? revision : null);
  function move(widget: Widget, direction: number) {
    if (!draft) return "Open Studio first.";
    const pos = draft.indexOf(widget);
    if (pos < 0 || pos + direction < 0 || pos + direction >= draft.length) return "No change.";
    const next = [...draft];
    next.splice(pos, 1);
    next.splice(pos + direction, 0, widget);
    return propose(next);
  }
  function propose(next: Layout | null) {
    confirmation.cancel();
    if (!next) {
      showOrb(false);
      selectSuggestion(null);
    }
    edit(next);
    report("");
    return next ? "Preview. " + describe(next) + ". This browser only." : "Preview closed.";
  }
  function save() {
    if (!draft) return "Open Studio first.";
    if (JSON.stringify(read(key)) !== JSON.stringify(history)) {
      setHistory(read(key));
      return "Home changed elsewhere. Review again.";
    }
    if (JSON.stringify(current) === JSON.stringify(draft)) return "Layout unchanged.";
    const next = {
      versions: [draft, ...versions].slice(0, 10),
      dates: [Date.now(), ...dates].slice(0, 10),
      inherited: false,
    };
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return "Could not save this layout.";
    }
    setHistory(next);
    if (evidence.enabled) compare(evidence);
    propose(null);
    return "Home updated on this device.";
  }
  function toggle(widget: Widget) {
    const base = draft ?? current;
    return propose(
      base.includes(widget) ? base.filter((item) => item !== widget) : [...base, widget],
    );
  }
  function download() {
    const file = new Blob([JSON.stringify(homeExtension(draft ?? current), null, 2)], {
      type: "application/json",
    });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = "orbit-home.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    return "Requested layout export. No project data is included.";
  }
  function request(text: string) {
    if (text.trim().startsWith("{")) {
      try {
        const proposal = text.length <= 4096 && parseHomeExtension(JSON.parse(text));
        if (proposal) return propose(proposal);
      } catch {
        /* Fail closed. */
      }
      return "Unsupported layout. Only Home widgets with read-only summary access are allowed.";
    }
    const value = text.toLowerCase();
    if (/^improve (the )?memory orb[.!]?$/.test(value)) {
      showOrb(true);
      propose(draft ?? current);
      return "Review the Memory proposal. Say build orb preview.";
    }
    const next: Layout = [];
    if (/blocked|held|waiting for review/.test(value)) next.push("Blocked agents");
    if (/failed|failure/.test(value)) next.push("Failed assignments");
    if (/total|count/.test(value)) next.push("Task totals");
    if (/bar|workload/.test(value)) next.push("Workload bars");
    if (/worker|process health/.test(value)) next.push("Worker health");
    if (/git|commit/.test(value)) next.push("Git activity");
    if (!next.length && !/graph only|orchestration only/.test(value))
      return "Try graph only, task totals, workload bars, worker health or Git activity.";
    return propose(
      /add|build|include|widget/.test(value)
        ? [...new Set([...(draft ?? current), ...next])]
        : next,
    );
  }
  useVoiceActions([
    { phrases: ["open studio", "customize home"], run: () => propose(current) },
    {
      phrases: ["improve the memory orb", "improve memory orb"],
      run: () => request("improve memory orb"),
    },
    { phrases: ["simplify this page", "simplify home"], run: () => propose([]) },
    { phrases: ["undo my last layout change", "restore the old behavior"], run: restore },
    {
      phrases: ["build a widget"],
      prefix: "build a widget",
      run: (text) => request("build a widget " + text),
    },
    {
      phrases: ["what would you improve", "what would you improve?"],
      run: () => {
        propose(draft ?? current);
        return advice;
      },
    },
    { phrases: ["preview home"], prefix: "preview home", run: request },
    ...(draft
      ? [
          { phrases: ["enable local counters"], run: () => resetCounters(true) },
          {
            phrases: ["clear local counters", "disable local counters"],
            run: () => resetCounters(false),
          },
          {
            phrases: ["read local counters"],
            run: () => (evidence.enabled ? evidenceText : "Counters off."),
          },
          {
            phrases: ["reset suggestions"],
            run: () => {
              try {
                localStorage.removeItem(key + ".dismissed");
                hide([]);
                return "Suggestions restored.";
              } catch {
                return "Storage unavailable.";
              }
            },
          },
          ...(suggested
            ? [
                {
                  phrases: ["never suggest this again"],
                  run: () => {
                    const message = dismiss(suggested);
                    if (!current.includes(suggested)) propose(draft.filter((w) => w !== suggested));
                    selectSuggestion(null);
                    return message;
                  },
                },
              ]
            : []),
          ...suggestions.flatMap(({ widget, reason }, i) => [
            {
              phrases: [
                "explain suggestion " + (i + 1),
                ...(i ? [] : ["explain the first suggestion"]),
              ],
              run: () => widget + ". " + reason,
            },
            {
              phrases: ["preview suggestion " + (i + 1), ...(i ? [] : ["preview it"])],
              run: () => previewSuggestion(widget),
            },
            { phrases: ["dismiss suggestion " + (i + 1)], run: () => dismiss(widget) },
          ]),
          ...widgets.map((widget) => ({
            phrases: ["toggle " + widget],
            run: () => toggle(widget),
          })),
          {
            phrases: ["read layout versions"],
            run: () =>
              versions
                .map(
                  (list, i) =>
                    i +
                    1 +
                    ". " +
                    (dates[i] ? new Date(dates[i]!).toLocaleString() + ". " : "") +
                    describe(list),
                )
                .join(". "),
          },
          ...versions.map((list, i) => ({
            phrases: ["preview layout version " + (i + 1)],
            run: () => propose(list),
          })),
          ...draft.flatMap((widget, i) =>
            [-1, 1].flatMap((by) =>
              i + by < 0 || i + by >= draft.length
                ? []
                : [
                    {
                      phrases: ["move " + widget + (by < 0 ? " up" : " down")],
                      run: () => move(widget, by),
                    },
                  ],
            ),
          ),
          { phrases: ["export layout"], run: download },
          {
            phrases: ["previous layout"],
            run: () => (versions[1] ? propose(versions[1]) : "No prior version."),
          },
          { phrases: ["cancel layout"], run: () => propose(null) },
          {
            phrases: ["apply layout", "keep this"],
            run: () => {
              confirmation.request(revision);
              return describe(draft) + ". This browser only. Say confirm layout.";
            },
          },
          {
            phrases: ["confirm layout"],
            run: () => (confirmation.consume(revision) ? save() : "Review the layout again."),
          },
        ]
      : []),
  ]);
  function render(list: Layout, preview = false) {
    return list.map((widget) => (
      <div key={widget}>
        {widget === "Blocked agents" || widget === "Failed assignments" ? (
          <TaskWidget report={widget} preview={preview} />
        ) : preview && widget === "Worker health" ? (
          <p className="rounded-lg border p-3 text-xs">
            Worker health · Read-only summary on Home. Open Activity to manage workers.
          </p>
        ) : widget === "Worker health" ? (
          health
        ) : widget === "Git activity" ? (
          git
        ) : (
          chart(tasks, widget === "Workload bars")
        )}
      </div>
    ));
  }
  return {
    content: render(current),
    button: (
      <Button
        size="orbit"
        variant="ghost"
        aria-label="Customize Home"
        title="Orbit Studio"
        onClick={() => propose(current)}
      >
        <PanelsTopLeft aria-hidden />
      </Button>
    ),
    dialog: draft && (
      <Modal title="Orbit Studio" onClose={() => propose(null)}>
        <div className="flex flex-col gap-4 text-sm">
          <p>
            Home · {title || "Default layout"}
            {inherited ? " · Inherited from default" : ""} · This device only
          </p>
          <p className="text-xs text-muted-foreground">
            Describe your layout or paste an Orbit Home JSON proposal. Review it before applying.
          </p>
          <OrbStudio requested={orb} />
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              report(request(String(new FormData(event.currentTarget).get("layout"))));
            }}
          >
            <input
              name="layout"
              aria-label="Describe Home"
              className="min-w-0 flex-1 rounded-lg border px-2"
              placeholder="Build a widget showing blocked agents"
            />
            <Button type="submit" size="orbit" variant="outline">
              Preview
            </Button>
          </form>
          <div className="flex flex-wrap gap-2">
            {widgets.map((widget) => (
              <Button
                key={widget}
                size="orbit"
                aria-pressed={draft.includes(widget)}
                variant={draft.includes(widget) ? "default" : "outline"}
                onClick={() => toggle(widget)}
              >
                {widget}
              </Button>
            ))}
          </div>
          <p className="text-muted-foreground">Current · {describe(current)}</p>
          <p role="status">{message || "Preview · " + describe(draft)}</p>
          {draft.length > 1 && (
            <ol className="space-y-1">
              {draft.map((widget, i) => (
                <li key={widget} className="flex items-center gap-2">
                  <span className="flex-1">
                    {i + 1} · {widget}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={"Move " + widget + " up"}
                    disabled={!i}
                    onClick={() => move(widget, -1)}
                  >
                    ↑
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={"Move " + widget + " down"}
                    disabled={i === draft.length - 1}
                    onClick={() => move(widget, 1)}
                  >
                    ↓
                  </Button>
                </li>
              ))}
            </ol>
          )}
          {render(draft, true)}
          {versions.length > 1 && (
            <select
              aria-label="Preview layout version"
              className="w-full rounded-lg border bg-background p-2"
              value=""
              onChange={(e) => {
                if (e.target.value) propose(versions[Number(e.target.value) - 1]!);
              }}
            >
              <option value="">Layout history · Preview a version</option>
              {versions.map((list, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} · {dates[i] ? new Date(dates[i]!).toLocaleString() + " · " : ""}
                  {describe(list)}
                </option>
              ))}
            </select>
          )}
          <section className="space-y-2 rounded-(--surface-radius) border bg-card p-3 text-xs">
            <h3 className="font-semibold">Suggestions · All projects</h3>
            <p className="text-muted-foreground">
              Based on current counts. Each adds one read-only panel. Benefits are estimates.
              Restore with Previous layout.
            </p>
            {!suggestions.length && <p>{advice}</p>}
            {suggestions.map(({ widget, reason }) => (
              <div key={widget} className="flex flex-wrap items-center gap-2 border-t pt-2">
                <p className="min-w-36 flex-1">
                  <b>{widget}</b> · {reason}
                </p>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={draft.includes(widget)}
                  onClick={() => previewSuggestion(widget)}
                >
                  Preview {widget}
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={"Dismiss " + widget}
                  onClick={() => report(dismiss(widget))}
                >
                  Dismiss
                </Button>
              </div>
            ))}
            {!!hidden.length && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  try {
                    localStorage.removeItem(key + ".dismissed");
                    hide([]);
                  } catch {
                    report("Storage unavailable.");
                  }
                }}
              >
                Reset suggestions
              </Button>
            )}
            <p>
              Service changes across this window until reload. Only counts and timing. Disabling
              clears all counters.
            </p>
            {evidence.enabled && <p>{evidenceText}</p>}
            {evidence.enabled && comparison && (
              <p>
                Before applying · {comparison.count} requests and {comparison.problems} uncertain or
                refused. Since applying · {evidence.count - comparison.count} requests and{" "}
                {evidence.problems - comparison.problems} uncertain or refused. Different workloads
                can affect these counts.
              </p>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={() => report(resetCounters(!evidence.enabled))}
            >
              {evidence.enabled ? "Clear and disable counters" : "Enable local counters"}
            </Button>
          </section>
          <StudioSidebar />
          <div className="flex flex-wrap gap-2">
            <Button size="orbit" variant="outline" onClick={download}>
              Export layout
            </Button>
            {versions[1] && (
              <Button size="orbit" variant="outline" onClick={() => propose(versions[1]!)}>
                Previous layout
              </Button>
            )}
            <Button size="orbit" variant="ghost" onClick={() => propose(null)}>
              Cancel
            </Button>
            <Button className="ml-auto" size="orbit" onClick={() => report(save())}>
              Apply layout
            </Button>
          </div>
        </div>
      </Modal>
    ),
  };
}
