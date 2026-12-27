import { runUiTask } from "~/lib/runUiTask";
import { useEffect, useState } from "react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type Goal,
  type ProjectLimits,
  type ApproveGoalInput,
} from "@orbit/contracts";
import {
  managementReport,
  projectUsage,
  supervisionHold,
  goalProgress,
} from "@orbit/shared/goalProgress";
import { squashAtomCommandFailure } from "@orbit/client-runtime/state/runtime";
import { useEnvironmentScope } from "../../state/session";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { serverEnvironment } from "../../state/server";
import { macDesktop } from "../../lib/macDefaults";
import { discoveryRequest } from "../automations/workflowRequest";
import { TeamForecast } from "../../components/chat/TeamForecast";
import { useGoals } from "./useGoals";

type Action = NonNullable<NonNullable<ApproveGoalInput["portion"]>["control"]>["action"];
type Model = ProjectLimits["models"][number];
const button = "font-medium text-[var(--orbit-live)] hover:underline disabled:opacity-50";
const field =
  "block w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground";
const key = (m: Model) => JSON.stringify([m.instanceId, m.model]);
function localDate(at: number) {
  if (!Number.isFinite(at)) return "";
  return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Settings({
  goal,
  value,
  set,
}: {
  goal: Goal;
  value: ProjectLimits;
  set: (v: ProjectLimits) => void;
}) {
  const project = goal.portions[0]!.supervision!.project;
  const [models, setModels] = useState<Model[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void discoveryRequest<{ models: Model[] }>(
      { action: "options", idea: "supervised", project },
      controller.signal,
    )
      .then((r) => {
        if (!controller.signal.aborted)
          setModels(r.models.map(({ instanceId, model }) => ({ instanceId, model })));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("Model list unavailable. Check provider settings.");
      });
    return () => controller.abort();
  }, [project]);
  const update = (patch: Partial<ProjectLimits>) => set({ ...value, ...patch });
  const numeric = (name: "tokens" | "dollars" | "perMillion" | "parallel", label: string) => (
    <label className="min-w-0">
      {label}
      <input
        className={field}
        type="number"
        min={name === "parallel" ? 1 : 0}
        max={name === "parallel" ? 4 : undefined}
        step={name === "tokens" || name === "parallel" ? 1 : "any"}
        value={value[name] || ""}
        placeholder="0"
        onChange={(e) => update({ [name]: Number(e.target.value) })}
      />
    </label>
  );
  return (
    <div className="grid min-w-0 gap-2">
      <label>
        Deadline · local time
        <input
          className={field}
          type="datetime-local"
          value={localDate(value.deadline)}
          onChange={(e) => update({ deadline: Date.parse(e.target.value) })}
        />
      </label>
      {[0, 1].map((i) => {
        const selected = value.models[i];
        return (
          <label key={i} className="min-w-0">
            {i ? "Fallback if unavailable" : "Assignment model"}
            <select
              className={field}
              value={selected ? key(selected) : ""}
              onChange={(e) => {
                const pick = models.find((m) => key(m) === e.target.value);
                const choices = value.models.filter((_, n) => n !== i);
                if (pick) choices.splice(i, 0, pick);
                update({ models: choices });
              }}
            >
              {i === 1 && <option value="">Wait for primary model</option>}
              {selected && !models.some((m) => key(m) === key(selected)) && (
                <option value={key(selected)}>
                  {selected.instanceId} · {selected.model} · Check availability
                </option>
              )}
              {models
                .filter((m) => !value.models.some((s, n) => i !== n && key(m) === key(s)))
                .map((m) => (
                  <option key={key(m)} value={key(m)}>
                    {m.instanceId} · {m.model}
                  </option>
                ))}
            </select>
          </label>
        );
      })}
      {error && <p role="alert">{error}</p>}
      <div className="grid grid-cols-2 gap-2">
        {numeric("parallel", "Parallel agents")}
        {numeric("tokens", "Token limit")}
        {numeric("dollars", "Spend limit · USD")}
        {numeric("perMillion", "USD per 1M tokens")}
      </div>
      <p>
        Zero leaves a limit off. Orbit checks reported usage before new assignments and retries.
        Active turns can exceed a limit. Spend uses your rate across selected models and excludes
        planning.
      </p>
      <label>
        <input
          type="checkbox"
          checked={value.rebalance}
          onChange={(e) => update({ rebalance: e.target.checked })}
        />{" "}
        Allow automatic reassignment among approved specialists
      </label>
      {goal.portions.some((p) => p.outputs?.length) && (
        <label>
          <input
            type="checkbox"
            checked={value.write}
            onChange={(e) => update({ write: e.target.checked })}
          />{" "}
          Allow declared file edits after pilot review
        </label>
      )}
    </div>
  );
}
function Controls({ goal, env }: { goal: Goal; env: EnvironmentId }) {
  const plan = goal.portions[0]!.supervision!;
  const [limits, setLimits] = useState(plan.limits);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  const [edit, setEdit] = useState(false);
  const approve = useAtomCommand(serverEnvironment.approveGoal, { reportFailure: false });
  const { refresh } = useGoals(env);
  const first = goal.portions[0]!;
  const proposal = plan.stage === "proposal";
  const pilot = plan.stage === "pilot" && first.dispatchState === "completed" && first.notified;
  const done = goal.portions.every((p) => p.dispatchState === "completed" && p.notified);
  const closed = done || goal.status === "stopped";
  const usage = projectUsage(goal);
  const audit = goalProgress(goal);
  const hold = supervisionHold(goal, now);
  const settings = JSON.stringify(plan.limits);
  useEffect(() => {
    setLimits(JSON.parse(settings));
    setEdit(false);
  }, [settings, plan.stage]);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);
  async function apply(action: Action) {
    if (busy) return;
    setBusy(true);
    setError("");
    await runUiTask(async () => {
      const response = await approve({
        environmentId: env,
        input: {
          goalTaskId: goal.goalTaskId,
          portion: {
            index: 0,
            revision: goal.updatedAt,
            control: { action, ...(action === "pause" || action === "resume" ? {} : { limits }) },
          },
        },
      });
      if (response._tag === "Failure") throw squashAtomCommandFailure(response);
      setEdit(false);
    }, (e) => {
      setError(e instanceof Error ? e.message : "Refresh and review the latest plan.");
    }, () => {
      refresh();
      setBusy(false);
    });
  }
  const act = (action: Action, label: string) => (
    <button type="button" className={button} disabled={busy} onClick={() => void apply(action)}>
      {label}
    </button>
  );
  return (
    <div className="grid min-w-0 gap-2 pt-2 text-muted-foreground">
      <p className="font-medium text-foreground">{plan.objective}</p>
      <p>{plan.root} · Local work only · External actions require a separate decision.</p>
      {!proposal && (
        <p>
          {audit.returned}/{audit.total} returned · {audit.verified} verified · {usage.running}{" "}
          running · {usage.tokens.toLocaleString()} recorded tokens
          {usage.cost !== null ? " · Est. $" + usage.cost.toFixed(3) : ""}
          {usage.unknown ? " · Incomplete usage" : ""}
        </p>
      )}
      {!closed && hold && (
        <p role="status" className="text-foreground">
          {hold}
        </p>
      )}
      {!closed && (
        <p>
          Due {new Date(plan.limits.deadline).toLocaleString()} · {plan.limits.parallel} at once ·{" "}
          {plan.limits.models.map((m) => m.model).join(" / ")}
        </p>
      )}
      {proposal && <TeamForecast goal={goal} environmentId={env} />}
      <details open={proposal}>
        <summary className="cursor-pointer">
          Milestones and permissions · {goal.portions.length}
        </summary>
        {goal.portions.map((p, i) => {
          const skills = plan.agents.find((a) => a.id === p.agentId)?.skills;
          return (
            <div className="space-y-1 border-t border-border py-2" key={p.assignmentId}>
              <p className="font-medium text-foreground">
                {i + 1}. {p.title} · {p.agentName}
              </p>
              <p>
                {i === 0
                  ? "Read-only pilot"
                  : p.reviewRole === "review"
                    ? "Independent review"
                    : p.outputs?.length
                      ? "Declared edits"
                      : "Read-only"}
                {p.dependsOn?.length
                  ? " · After " + p.dependsOn.map((n) => n + 1).join(", ")
                  : i
                    ? " · After pilot"
                    : ""}
              </p>
              <p className="whitespace-pre-wrap">{p.instructions}</p>
              {p.outputs?.map((file) => (
                <p key={file}>{file}</p>
              ))}
              {p.criteria?.map((check) => (
                <p key={check}>✓ Required · {check}</p>
              ))}
              {!!skills?.length && <p>Available skills · {skills.join(", ")}</p>}
              {p.routingReason && <p>{p.routingReason}</p>}
              {p.dispatchError && <p>{p.dispatchError}</p>}
              {p.result && (
                <details>
                  <summary className="cursor-pointer">Result</summary>
                  <p className="whitespace-pre-wrap">{p.result}</p>
                </details>
              )}
            </div>
          );
        })}
      </details>
      {pilot && (
        <div className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-border p-2 text-foreground">
          {first.result}
        </div>
      )}
      {!closed && (
        <fieldset disabled={busy} className="grid min-w-0 gap-2">
          {!proposal && (
            <div className="flex flex-wrap gap-3">
              {plan.paused ? act("resume", "Resume scheduling") : act("pause", "Pause new work")}
              {!pilot && (
                <button className={button} type="button" onClick={() => setEdit(!edit)}>
                  {edit ? "Close settings" : "Review limits"}
                </button>
              )}
            </div>
          )}
          {(proposal || pilot || edit) && <Settings goal={goal} value={limits} set={setLimits} />}
          {proposal
            ? act("pilot", "Approve read-only pilot only")
            : pilot && !plan.paused
              ? act("expand", "Accept pilot and approve remaining milestones")
              : edit
                ? act("limits", "Save limits")
                : null}
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      {!proposal && (
        <details open={closed}>
          <summary className="cursor-pointer text-foreground">
            {done ? audit.audit : "Progress and decisions"}
          </summary>
          <p className="whitespace-pre-wrap">{managementReport(goal, now)}</p>
        </details>
      )}
    </div>
  );
}
export function SupervisedProject({
  goal,
  environmentId,
}: {
  goal: Goal;
  environmentId?: EnvironmentId | undefined;
}) {
  const env = usePrimaryEnvironmentId();
  const allowed = useEnvironmentScope(env, AuthOrchestrationOperateScope);
  const [open, setOpen] = useState(false);
  const plan = goal.portions[0]?.supervision;
  if (!env || !allowed || !plan || !macDesktop || (environmentId && environmentId !== env))
    return null;
  const status =
    goal.status === "stopped"
      ? "Stopped"
      : plan.paused
        ? "Paused"
        : plan.stage === "proposal"
          ? "Review plan"
          : plan.stage === "pilot"
            ? goal.portions[0]?.notified
              ? "Review pilot"
              : "Pilot"
            : goal.portions.every((p) => p.dispatchState === "completed" && p.notified)
              ? "Delivery"
              : "Active";
  return (
    <details
      className="min-w-0 rounded-lg border border-border p-2 text-xs leading-relaxed [overflow-wrap:anywhere]"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium text-[var(--orbit-live)]">
        Supervised project · {status}
      </summary>
      {open && <Controls key={goal.goalTaskId} goal={goal} env={env} />}
    </details>
  );
}
export function ProjectPlans({ project }: { project: string }) {
  const { goals } = useGoals();
  return (
    <>
      {goals
        .filter((g) => g.portions[0]?.supervision?.project === project && g.status !== "stopped")
        .slice(0, 5)
        .map((goal) => (
          <SupervisedProject key={goal.goalTaskId} goal={goal} />
        ))}
    </>
  );
}
