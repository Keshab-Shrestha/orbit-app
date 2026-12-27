import { WorkIntelligence } from "~/orbit/helpers/WorkIntelligence";
import { TASK_CATEGORIES, type ServerProvider, type TaskRoutingPolicy } from "@orbit/contracts";
import { useEffect, useState } from "react";
import { CATEGORY_LABELS } from "~/orbit/helpers/taskCategory";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { FoldedSettingsSection } from "./FoldedSettingsSection";

type Snapshot = { revision: number; policy: TaskRoutingPolicy };
type Rule = TaskRoutingPolicy["models"][number];
const key = (rule: Rule) => JSON.stringify([rule.instanceId, rule.model]);
const picker = "min-w-0 max-w-full rounded-md border bg-background px-2 py-1 text-xs";

async function request(update?: Snapshot, signal?: AbortSignal): Promise<Snapshot> {
  const response = await fetch("/api/rag/task-routing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update ?? {}),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 409)
    throw new Error("Settings or available models changed. Reload to review the latest choices.");
  if (!response.ok) throw new Error("Orbit could not access routing settings. Please try again.");
  return response.json();
}

export function TaskRoutingSettings({ providers }: { providers: readonly ServerProvider[] }) {
  const [saved, setSaved] = useState<Snapshot>();
  const [draft, setDraft] = useState<TaskRoutingPolicy>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError("");
    request(undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setSaved(data);
          setDraft(data.policy);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [reload]);

  async function save() {
    if (!saved || !draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await request({ revision: saved.revision, policy: draft });
      setSaved(data);
      setDraft(data.policy);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to save routing settings.");
    }
    setBusy(false);
  }
  const catalog = new Map<string, { rule: Rule; label: string }>();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if (model.isLegacy) continue;
      const rule: Rule = { instanceId: provider.instanceId, model: model.slug, kind: "all", economy: false };
      catalog.set(key(rule), {
        rule,
        label: [
          provider.displayName && provider.displayName !== provider.instanceId ? provider.displayName + " (" + provider.instanceId + ")" : provider.instanceId,
          model.name,
          model.slug === model.name ? "" : model.slug,
        ]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
  const used = new Set(draft?.models.map(key));
  const patch = (changes: Partial<TaskRoutingPolicy>) => setDraft((old) => old && { ...old, ...changes });
  const update = (index: number, entry: Rule | null) => {
    const models = draft?.models.flatMap((r, i) => (i !== index ? [r] : entry ? [entry] : [])) ?? [];
    patch({ models, ...(!models.length ? { automatic: false, crossProvider: false } : {}) });
  };
  return (
    <FoldedSettingsSection
      id="task-routing"
      title="Task skills and model routing"
      summary={
        saved
          ? [
              saved.policy.selective ? "Selective skills" : "All assigned skills",
              saved.policy.automatic ? "Automatic models" : "Manual models",
            ].join(" · ")
          : null
      }
    >
      {draft && (
        <fieldset disabled={busy} className="min-w-0 space-y-3 px-3 py-2.5 text-xs sm:px-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">Select skills by task</div>
              <p className="text-muted-foreground">
                Keep all assignments. Load matching instructions first, without duplicates, within the context
                budget.
              </p>
            </div>
            <Switch
              size="sm"
              aria-label="Select skills by task"
              checked={draft.selective}
              onCheckedChange={(v) => patch({ selective: Boolean(v) })}
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium">Automatic task models</div>
              <p className="text-muted-foreground">
                For new tasks without a fixed model, compare approved choices by availability, past results,
                speed and token use. Ties follow list order. If none qualify, keep the original model.
              </p>
            </div>
            <Switch
              size="sm"
              aria-label="Automatic task models"
              checked={draft.automatic}
              disabled={!draft.models.length}
              onCheckedChange={(v) => patch({ automatic: Boolean(v) })}
            />
          </div>
          <p className="text-muted-foreground">
            Add models you approve for this Mac, then turn on automatic selection. Usage may incur charges.
            Economy marks a model you prefer for lower costs, especially on quick tasks.
          </p>
          {draft.models.map((rule, i) => {
            const label =
              catalog.get(key(rule))?.label ?? [rule.instanceId, rule.model, "Unavailable"].join(" · ");
            return (
              <div key={key(rule)} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 basis-40 break-words">{label}</span>
                <select
                  className={picker}
                  aria-label={"Work allowed for " + label}
                  value={rule.kind}
                  onChange={(e) => update(i, { ...rule, kind: e.target.value as Rule["kind"] })}
                >
                  <option value="all">Any task</option>
                  {TASK_CATEGORIES.map((kind) => (
                    <option key={kind} value={kind}>
                      {CATEGORY_LABELS[kind]}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={rule.economy}
                    onChange={(e) => update(i, { ...rule, economy: e.target.checked })}
                  />{" "}
                  Economy
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  aria-label={"Remove " + label}
                  onClick={() => update(i, null)}
                >
                  Remove
                </Button>
              </div>
            );
          })}
          <select
            className={picker}
            value=""
            aria-label="Add approved model"
            disabled={used.size >= 128 || !catalog.size}
            onChange={(e) => {
              const entry = catalog.get(e.target.value);
              if (entry && !used.has(e.target.value)) patch({ models: [...draft.models, entry.rule] });
            }}
          >
            <option value="">{catalog.size ? "Add approved model…" : "No models available"}</option>
            {Array.from(catalog, ([id, entry]) =>
              used.has(id) ? null : (
                <option key={id} value={id}>
                  {entry.label}
                </option>
              ),
            )}
          </select>
          {draft.models.length > 0 && (
            <div className="flex items-center justify-between gap-3">
              <span>Allow task content to go to other approved provider accounts</span>
              <Switch
                size="sm"
                aria-label="Allow other approved provider accounts"
                checked={draft.crossProvider}
                onCheckedChange={(v) => patch({ crossProvider: Boolean(v) })}
              />
            </div>
          )}
          {draft !== saved?.policy && (
            <div className="flex gap-2">
              <Button size="sm" type="button" disabled={busy} onClick={() => void save()}>
                Save routing
              </Button>
              <Button
                size="sm"
                variant="outline"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(saved?.policy);
                  setError("");
                }}
              >
                Cancel
              </Button>
            </div>
          )}
        </fieldset>
      )}
      {error && (
        <div role="alert" className="flex items-center gap-2 px-3 py-2 text-xs sm:px-4">
          {error}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setReload((r) => r + 1)}
          >
            Reload
          </Button>
        </div>
      )}
      {busy && (
        <div role="status" className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
          Updating routing settings…
        </div>
      )}
      <WorkIntelligence view="routing" />
    </FoldedSettingsSection>
  );
}
