import type { LearningReview } from "@orbit/shared/agentPerformance";
import { compare, finding, readReview, type Comparison } from "./learningReview";
import { MatchedResults } from "./ContinuousLearning";
import { useEffect, useState } from "react";
import type { Improvement, OrbitApi, Task } from "../api";
import { useOrbitApi } from "../api";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { MacReviewAction } from "../../components/chat/MacReviewAction";
import { useVoiceActions } from "../voice/voiceActions";

const causes = [
  [
    "Validation",
    /validation|missing field|type mismatch|invalid input/i,
    "Validate required inputs against the task before acting. If an input is ambiguous, ask for clarification.",
  ],
  [
    "Verification",
    /verification|assertion|regression|incorrect output/i,
    "Compare the result against each acceptance criterion and report any criterion that could not be verified.",
  ],
  [
    "Handoff",
    /handoff|duplicate delegation|wrong agent/i,
    "Before delegating, check whether the intended specialist already owns this work. Reuse the existing assignment when possible.",
  ],
] as const;
const failed = (t: Task) => t.state === "failed" || (t.rating !== null && t.rating <= 2);
function category(t: Task) {
  const text = [t.ratingNote, ...t.labels].filter(Boolean).join(" ");
  if (/cancel|outage|rate limit|disconnected/i.test(text)) return;
  return causes.find(([, pattern]) => pattern.test(text));
}
function independent(tasks: readonly Task[]) {
  const roots = new Map<string, Task>();
  for (const t of tasks) {
    const key = t.parentId ?? t.id;
    const prev = roots.get(key);
    if (!prev || prev.updatedAt < t.updatedAt) roots.set(key, t);
  }
  return [...roots.values()];
}
export function RecurringIssues({
  tasks,
  api,
  items,
  refresh,
}: {
  tasks: readonly Task[];
  api: OrbitApi;
  items: readonly Improvement[];
  refresh: () => void;
}) {
  const groups = new Map<string, Task[]>();
  const [message, setMessage] = useState("");
  for (const t of independent(tasks)) {
    const cause = category(t);
    if (!cause || !failed(t) || !t.agentId) continue;
    const key = t.agentId + cause[0];
    const group = groups.get(key) ?? [];
    group.push(t);
    groups.set(key, group);
  }
  const issues = [...groups.values()].filter(
    (group) =>
      group.length >= 2 &&
      !items.some((i) => i.target === group[0]?.agentId && group.every((t) => i.evidence.includes(t.id))),
  );
  const draft = async (group: Task[]) => {
    const agent = (await api.agents.list()).find((a) => a.id === group[0]?.agentId);
    if (!agent) return "Agent unavailable.";
    const cause = category(group[0]!)!;
    if (agent.soul.includes(cause[2])) return "This guidance is already present.";
    await api.improvements.propose({
      kind: "soul",
      target: agent.id,
      expectedText: agent.soul,
      text: agent.soul.trimEnd() + "\n\n" + cause[2],
      evidence: group.slice(0, 5).map((t) => t.id),
      why:
        cause[0] +
        " appeared in " +
        group.length +
        " independent tasks. Aim to reduce repeat failures. Review the risk of extra steps before approval.",
    });
    refresh();
    return "Draft ready for review. No agent instructions changed.";
  };
  useVoiceActions([
    {
      phrases: ["read recurring issues"],
      run: () =>
        issues.map((g) => category(g[0]!)![0] + " across " + g.length + " tasks").join(". ") ||
        "No recurring issues with enough evidence.",
    },
  ]);
  if (!issues.length && !message) return null;
  return (
    <section className="grid gap-2 rounded-(--surface-radius) border bg-card p-3 text-xs">
      <strong>Recurring issues</strong>
      {issues.map((group) => (
        <div key={group[0]!.id}>
          {category(group[0]!)![0]} · {group.length} independent tasks
          <p>{category(group[0]!)![2]}</p>
          <MacReviewAction
            label="Draft improvement"
            target={group[0]!.title}
            revision={JSON.stringify(group.map((t) => [t.id, t.updatedAt]))}
            submit={async () => {
              const m = await draft(group);
              setMessage(m);
              return m;
            }}
          />
        </div>
      ))}
      <span role="status">{message}</span>
    </section>
  );
}

function sample(item: Improvement, tasks: readonly Task[], after: boolean, since = item.decidedAt ?? 0) {
  const seeds = tasks.filter((t) => item.evidence.includes(t.id));
  const labels = new Set(seeds.flatMap((t) => t.labels));
  if (!labels.size) return [];
  return independent(
    tasks.filter(
      (t) =>
        t.agentId === item.target &&
        t.labels.some((l) => labels.has(l)) &&
        (after ? Date.parse(t.createdAt) >= since : Date.parse(t.updatedAt) < since) &&
        (t.state === "done" || t.state === "failed"),
    ),
  );
}
const report = (rows: Task[]) =>
  rows.filter((t) => t.state === "done" && !failed(t)).length + "/" + rows.length + " satisfactory";
type Trial = {
  id: string;
  version: number | null;
  start: number;
  end: number;
  matched?: { keys: string[]; kind: Improvement["kind"]; decision: number; skillVersion: string | null };
};
const keyFor = (env: string) => "orbit.agent.trial.v1." + env;
const noticeFor = (env: string) => "orbit.agent.trial.result.v1." + env;
function trialOf(raw: string | null): Trial | null {
  if (!raw) return null;
  try {
    const trial = JSON.parse(raw) as Trial;
    if (
      !trial ||
      typeof trial.id !== "string" ||
      !Number.isFinite(trial.start) ||
      !Number.isFinite(trial.end) ||
      trial.end <= trial.start ||
      trial.end - trial.start > 7 * 86400000
    )
      return null;
    if (
      trial.matched &&
      (!Array.isArray(trial.matched.keys) ||
        !trial.matched.keys.length ||
        !trial.matched.keys.every((k) => typeof k === "string"))
    )
      return null;
    return trial;
  } catch {
    return null;
  }
}
async function skillVersion(api: OrbitApi, item: Improvement) {
  const [skill, versions] = await Promise.all([
    api.skills.get(item.target),
    api.skills.versions(item.target),
  ]);
  if (
    !skill ||
    skill.readOnly ||
    skill.archived ||
    skill.mergedBody ||
    skill.appliedMerge ||
    skill.source !== "own" ||
    skill.body.trim() !== item.newText.trim() ||
    !versions[0]
  )
    return null;
  return versions[0].id;
}
export function Outcomes({
  item,
  tasks,
  review,
}: {
  item: Improvement;
  tasks: readonly Task[];
  review?: LearningReview | undefined;
}) {
  const env = usePrimaryEnvironmentId(),
    api = useOrbitApi();
  const key = env ? keyFor(env) : "";
  const [active, setActive] = useState(() => (key ? localStorage.getItem(key) : null));
  const [comparison, setComparison] = useState<Comparison>();
  const trial = trialOf(active);
  const own = trial?.id === item.id;
  const legacyBefore = sample(item, tasks, false),
    legacyAfter = sample(item, tasks, true);
  const legacy = "Before " + report(legacyBefore) + ". After " + report(legacyAfter) + ".";
  useEffect(() => {
    let live = true;
    setComparison(undefined);
    if (item.state === "applied" && review)
      void compare(
        item,
        review.rows,
        own && trial?.matched ? { start: trial.start, keys: trial.matched.keys } : undefined,
      )
        .then((value) => {
          if (live) setComparison(value);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [item, review, active]);
  useEffect(() => {
    if (!key) return;
    const timer = window.setInterval(() => setActive(localStorage.getItem(key)), 10000);
    return () => window.clearInterval(timer);
  }, [key]);
  useVoiceActions([
    {
      phrases: ["read improvement outcomes"],
      run: () =>
        comparison ? finding(comparison).message : item.kind === "soul" ? legacy : "No matched outcomes yet.",
    },
  ]);
  if (item.state !== "applied") return null;
  const enough =
    !!comparison && comparison.before.length >= 3 && (item.kind === "skill" || item.appliedVersion !== null);
  const notice = env ? localStorage.getItem(noticeFor(env)) : null;
  return (
    <section className="grid gap-2 text-xs">
      {comparison ? (
        <MatchedResults comparison={comparison} />
      ) : (
        <p className="text-muted-foreground">Waiting for comparable run records.</p>
      )}
      {item.kind === "soul" && legacyBefore.length + legacyAfter.length > 0 && (
        <details>
          <summary className="cursor-pointer">Earlier label-based comparison</summary>
          <p>{legacy} Shared task labels only. This estimate is separate from the matched review.</p>
        </details>
      )}
      {notice?.startsWith(item.id + "|") && <p>{notice.slice(item.id.length + 1)}</p>}
      {active && !own && <p>A trial is already active for another improvement.</p>}
      {key && (own || (!active && enough)) && (
        <>
          {own && !trial?.matched ? (
            <p>Your existing label-based rollback trial is active.</p>
          ) : (
            <p>
              {own && trial
                ? "Trial runs until " + new Date(trial.end).toLocaleString() + ". "
                : "Optional seven-day trial. "}
              While Orbit is running, restore this exact change only if at least three matched pairs show a
              drop of 20 percentage points or more, with at least two independent failures or low ratings and
              more than before. Only work started during the trial counts toward the new results.
            </p>
          )}
          <MacReviewAction
            label={own ? "Stop active trial" : "Start rollback trial"}
            target={item.targetName ?? item.target}
            revision={JSON.stringify([
              active,
              item.id,
              item.appliedVersion,
              item.decidedAt,
              comparison?.keys,
            ])}
            submit={async () => {
              if (localStorage.getItem(key) !== active) return "Trial changed. Reopen this review.";
              if (own) {
                localStorage.removeItem(key);
                setActive(null);
                return "Trial stopped.";
              }
              if (!item.decidedAt || !enough) return "More evidence is needed.";
              const checked = await compare(item, (await readReview()).rows);
              const stamp = item.kind === "skill" ? await skillVersion(api, item) : null;
              if (item.kind === "skill" && !stamp)
                return "Review this skill version before starting a trial.";
              if (
                item.kind === "soul" &&
                !(await api.agents.list()).some(
                  (a) => a.id === item.target && a.soulVersion === item.appliedVersion,
                )
              )
                return "Agent instructions changed.";
              if (
                checked.before.length < 3 ||
                localStorage.getItem(key) !== null ||
                !(await api.improvements.list("applied")).some(
                  (i) => i.id === item.id && i.decidedAt === item.decidedAt,
                )
              )
                return "The evidence or decision changed. Refresh this review.";
              if (localStorage.getItem(key) !== null) return "A trial is already active.";
              const start = Date.now();
              const record: Trial = {
                id: item.id,
                version: item.appliedVersion,
                start,
                end: start + 7 * 86400000,
                matched: {
                  kind: item.kind,
                  keys: checked.keys,
                  decision: item.decidedAt,
                  skillVersion: stamp,
                },
              };
              const raw = JSON.stringify(record);
              localStorage.removeItem(noticeFor(env!));
              localStorage.setItem(key, raw);
              setActive(raw);
              return "Seven-day trial started.";
            }}
          />
        </>
      )}
    </section>
  );
}
export function TrialMonitor() {
  const api = useOrbitApi(),
    env = usePrimaryEnvironmentId();
  useEffect(() => {
    if (!env) return;
    const key = keyFor(env),
      notice = noticeFor(env);
    let stopped = false;
    async function check() {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const trial = trialOf(raw);
      if (!trial) {
        localStorage.removeItem(key);
        return;
      }
      const valid = () => !stopped && localStorage.getItem(key) === raw;
      const close = (message: string) => {
        if (!valid()) return;
        localStorage.setItem(notice, trial.id + "|" + message + " · " + new Date().toLocaleString());
        localStorage.removeItem(key);
        window.dispatchEvent(new Event("orbit-learning-trial"));
      };
      if (Date.now() >= trial.end) return close("Trial ended. No automatic rollback.");
      const item = (await api.improvements.list("applied")).find((i) => i.id === trial.id);
      if (!valid()) return;
      if (!item || item.appliedVersion !== trial.version)
        return close("Trial stopped after a change to the decision.");
      let reason = "";
      if (trial.matched) {
        const guard = trial.matched;
        if (guard.kind !== item.kind || guard.decision !== item.decidedAt)
          return close("Trial stopped after a version change.");
        if (item.kind === "skill") {
          if (!guard.skillVersion || (await skillVersion(api, item)) !== guard.skillVersion)
            return close("Skill changed. Trial stopped.");
        } else if (
          !(await api.agents.list()).some((a) => a.id === item.target && a.soulVersion === trial.version)
        )
          return close("Instructions changed. Trial stopped.");
        const data = await readReview();
        const result = finding(await compare(item, data.rows, { start: trial.start, keys: guard.keys }));
        if (!result.revert) return;
        reason =
          "Restored previous instructions after " +
          result.after.failed +
          " failures or low ratings across " +
          result.after.n +
          " matched pairs (" +
          result.change +
          " percentage points).";
      } else {
        if (item.kind !== "soul" || trial.version === null) return close("Trial version unavailable.");
        const rows = sample(item, await api.tasks.list(), true, trial.start);
        if (rows.filter(failed).length < 2) return;
        reason = "Restored the previous agent version after two independent failures in the original trial.";
      }
      if (!valid() || Date.now() >= trial.end) return;
      await api.improvements.revert(item.id);
      close(reason);
    }
    const run = () =>
      void navigator.locks
        ?.request(key, { ifAvailable: true }, (lock) => (lock ? check() : undefined))
        .catch(() => {});
    run();
    const timer = window.setInterval(run, 60000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [api, env]);
  return null;
}
