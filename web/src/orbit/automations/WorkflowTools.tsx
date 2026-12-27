import { useState } from "react";
import {
  checkpointPrefix,
  draftPrompt,
  needsCheckpoint,
  needsWorkflowApproval,
  requirementsForStep,
} from "@orbit/shared/workflowPlan";
import { effectiveDependencies, MAX_GRAPH_STEPS } from "@orbit/shared/workflowGraph";
import type { WorkflowStep } from "../api/types";
import type { Insight } from "./workflowReview";

const recipes = [
  [
    "Release review",
    "Inspect the current changes for release risks then list verification gaps then prepare a rollback checklist.",
  ],
  [
    "Daily brief",
    "Every weekday at 09:00, review project progress then summarize blockers then draft the next actions for review.",
  ],
  [
    "Second opinion",
    "Repeat 2 times: Review the design for accessibility gaps from a different perspective then reconcile the findings.",
  ],
] as const;
export function RecipeMenu({ choose }: { choose: (s: string) => void }) {
  return (
    <div className="bt-toolbar text-xs">
      Start from
      {recipes.map(([name, text]) => (
        <button
          type="button"
          className="bt-action"
          title={text}
          key={name}
          onClick={() => choose(text)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function expandParts(parts: readonly string[]) {
  const result: string[] = [];
  for (const part of parts) {
    const match = /^repeat\s+(\d+)\s+times?:\s*([\s\S]+)$/i.exec(part);
    const count = match ? Number(match[1]) : 1;
    if (!count || result.length + count > MAX_GRAPH_STEPS) return null;
    const body = match ? match[2]! : part;
    const rule = requirementsForStep(draftPrompt(body));
    if (count > 1 && (needsWorkflowApproval(body) || rule.files.length || rule.invalid))
      return null;
    for (let i = 0; i < count; i++)
      result.push(count === 1 ? body : body + "\nPass " + (i + 1) + " of " + count + ".");
  }
  return result;
}

export function CostRange({ stats, count }: { stats: Insight[]; count: number }) {
  const [price, set] = useState("");
  const tokens =
    stats.length === count && stats.every((s) => s.tokens != null)
      ? stats.reduce((sum, s) => sum + (s.tokens ?? 0), 0)
      : null;
  const cost =
    tokens != null && price && Number.isFinite(+price) && +price >= 0
      ? (tokens * Number(price)) / 1000000
      : null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer">
        Estimate run cost{" "}
        {cost !== null
          ? " · " +
            cost.toLocaleString(undefined, {
              style: "currency",
              currency: "USD",
              maximumFractionDigits: 4,
            })
          : ""}
      </summary>
      <label className="my-2 flex flex-wrap items-center gap-2">
        Blended USD per million tokens
        <input
          className="w-24 rounded border px-2 py-1"
          type="number"
          min="0"
          step="any"
          value={price}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <p className="text-muted-foreground">
        {tokens == null
          ? "Waiting for measured token estimates for all steps."
          : "Uses estimated main-agent tokens across all branches. Actual billing may differ."}
      </p>
    </details>
  );
}

const dragType = "application/x-orbit-step";
export function StepTools({
  steps,
  index,
  update,
}: {
  steps: readonly WorkflowStep[];
  index: number;
  update: (next: readonly WorkflowStep[]) => void;
}) {
  const [over, highlight] = useState(false);
  const step = steps[index]!;
  const graph = effectiveDependencies(steps);
  const waits = graph.get(step.id) ?? [];
  const patch = (change: Partial<WorkflowStep>) =>
    update(steps.map((s) => (s.id === step.id ? { ...s, ...change } : s)));
  const guard = step.prompt.startsWith(checkpointPrefix);
  const rule = requirementsForStep(step.prompt);
  const repeatable = !needsWorkflowApproval(step.prompt) && !rule.files.length && !rule.invalid;
  function connect(id: string, add: boolean) {
    if (add && (!steps.slice(0, index).some((s) => s.id === id) || waits.includes(id))) return;
    patch({ dependsOn: add ? [...waits, id] : waits.filter((dep) => dep !== id) });
  }
  function append(repeat: boolean) {
    let n = steps.length + 1;
    const used = new Set(steps.map(s=>s.id));
    while (used.has("s"+n)) n += 1;
    const id = "s" + n;
    const copy = {
      id,
      agentId: repeat ? step.agentId : "",
      prompt: repeat ? step.prompt : draftPrompt("Review the result and identify the next action."),
      dependsOn: [step.id],
    };
    const next = steps.map((s) => ({
      ...s,
      dependsOn: (graph.get(s.id) ?? []).map((d) => (d === step.id ? id : d)),
    }));
    update([...next.slice(0, index + 1), copy, ...next.slice(index + 1)]);
  }
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="bt-action cursor-grab"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(dragType, step.id);
            e.dataTransfer.effectAllowed = "copy";
          }}
        >
          Drag output {index + 1}
        </span>
        {steps.length < MAX_GRAPH_STEPS && (
          <>
            <button type="button" className="bt-action" onClick={() => append(false)}>
              Insert after
            </button>
            {repeatable && (
              <button type="button" className="bt-action" onClick={() => append(true)}>
                Repeat once
              </button>
            )}
          </>
        )}
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={needsCheckpoint(step.prompt)}
            disabled={needsCheckpoint(step.prompt) && !guard}
            onChange={() =>
              patch({
                prompt: guard
                  ? step.prompt.replace(/^Orbit checkpoint:.*\r?\n?/, "")
                  : checkpointPrefix + " Only proceed after owner review.\n" + step.prompt,
              })
            }
          />
          Ask before running
        </label>
      </div>
      {needsCheckpoint(step.prompt) && (
        <p>
          Edit the checkpoint line to describe the condition. You can approve, skip the branch and
          its dependents, or stop the run.
        </p>
      )}
      {(index > 0 || waits.length > 0) && (
        <div
          className="flex flex-wrap items-center gap-2 rounded border p-2"
          style={over ? { borderColor: "var(--bt-accent)" } : undefined}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes(dragType)) {
              e.preventDefault();
              highlight(true);
            }
          }}
          onDragLeave={() => highlight(false)}
          onDrop={(e) => {
            highlight(false);
            const id = e.dataTransfer.getData(dragType);
            if (id) {
              e.preventDefault();
              connect(id, true);
            }
          }}
        >
          <span>{waits.length ? "Use outputs from" : "Independent · drop an earlier output"}</span>
          {steps.map((other, i) =>
            i < index || waits.includes(other.id) ? (
              <button
                key={other.id}
                type="button"
                className="bt-action"
                aria-pressed={waits.includes(other.id)}
                onClick={() => connect(other.id, !waits.includes(other.id))}
              >
                {waits.includes(other.id) ? "✓ " : "+"}
                {i + 1}
              </button>
            ) : null,
          )}
        </div>
      )}
    </div>
  );
}
