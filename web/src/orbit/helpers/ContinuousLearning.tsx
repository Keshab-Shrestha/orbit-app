import { useState, useEffect } from "react";
import { Link } from "@tanstack/react-router";
import type { LearningReview, LearningPattern } from "@orbit/shared/agentPerformance";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { MacReviewAction } from "../../components/chat/MacReviewAction";
import { Button } from "../../components/ui/button";
import type { Agent, Improvement, OrbitApi, Task } from "../api";
import { useVoiceActions } from "../voice/voiceActions";
import {
  compare,
  finding,
  prepareLearning,
  priorDecision,
  readReview,
  type Comparison,
} from "./learningReview";

export function useEvidence(enabled: boolean) {
  const [data, setData] = useState<LearningReview>();
  const [issue, setIssue] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number;
    async function update() {
      try {
        if (!document.hidden) {
          const value = await readReview(controller.signal);
          if (!controller.signal.aborted) {
            setIssue(false);
            setData(value);
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          setIssue(true);
          setData(undefined);
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(update, 60000);
    }
    void update();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [enabled, revision]);
  return { data, issue, reload: () => setRevision((n) => n + 1) };
}
export function LearningInsights({
  items,
  api,
  agents,
  tasks,
  onChange,
  onReview,
  evidence,
}: {
  items: readonly Improvement[];
  api: OrbitApi;
  agents: readonly Agent[];
  tasks: readonly Task[];
  onChange: () => void;
  onReview: (item: Improvement) => void;
  evidence: ReturnType<typeof useEvidence>;
}) {
  const { data, issue, reload } = evidence;
  const [message, setMessage] = useState("");
  const [trialChange, setTrialChange] = useState(0);
  const [more, setMore] = useState(false);
  const [checks, setChecks] = useState<Array<{ item: Improvement; result: ReturnType<typeof finding> }>>([]);
  const projects = useProjects(),
    env = usePrimaryEnvironmentId();
  useEffect(() => {
    let active = true;
    if (!data) return;
    void Promise.all(
      items
        .filter((item) => item.state === "applied")
        .map(async (item) => ({ item, result: finding(await compare(item, data.rows)) })),
    )
      .then((rows) => {
        if (active) setChecks(rows.filter((r) => r.result.enough));
      })
      .catch(() => {
        if (active) setChecks([]);
      });
    return () => {
      active = false;
    };
  }, [data, items]);
  useEffect(() => {
    const listener = () => {
      setTrialChange((n) => n + 1);
      onChange();
    };
    window.addEventListener("orbit-learning-trial", listener);
    return () => window.removeEventListener("orbit-learning-trial", listener);
  }, [onChange]);
  const receipt = env ? localStorage.getItem("orbit.agent.trial.result.v1." + env) : null;
  const trialItem = receipt ? items.find((item) => receipt.startsWith(item.id + "|")) : undefined;
  const pending = (data?.patterns ?? []).flatMap((pattern) => {
    const row = data?.rows.find((r) => r.task === pattern.evidence[0]);
    if (!row || priorDecision(pattern, row.agent, items)) return [];
    const agent = agents.find((a) => a.id === row.agent);
    if (!agent) return [];
    const project = projects.find((p) => p.id === row.project && p.environmentId === env);
    const title = [pattern.issue, agent.name, project?.title ?? "Project", row.category].join(" · ");
    return [{ pattern, title, agent }];
  });
  const review = async (pattern: LearningPattern, kind: "soul" | "skill", skillId?: string) => {
    try {
      const created = await prepareLearning(api, pattern.id, kind, skillId);
      const text = "Draft ready for review. No instructions changed.";
      setMessage(text);
      onChange();
      reload();
      return text;
    } catch (e) {
      const text = e instanceof Error ? e.message : "Could not create a draft.";
      setMessage(text);
      reload();
      return text;
    }
  };
  const summary = issue
    ? "Learning evidence unavailable."
    : !data
      ? "Reading evidence…"
      : !data.reviewed
        ? "Waiting for the first scheduled review."
        : pending.length +
          " suggestions · " +
          data.rows.length +
          " task outcomes · reviewed " +
          new Date(data.reviewed).toLocaleString();
  useVoiceActions([
    {
      phrases: ["read learning review"],
      run: () => [summary, ...pending.slice(0, 4).map((x) => x.title)].join(". "),
    },
    {
      phrases: ["refresh learning evidence"],
      run: () => {
        reload();
        return "Refreshing learning evidence.";
      },
    },
  ]);
  return (
    <section className="grid gap-2 border-t py-3 text-xs" aria-label="Learning review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Learning review</h3>
        <Button type="button" size="xs" variant="outline" onClick={reload}>
          Refresh
        </Button>
      </div>
      <p className="text-muted-foreground">{summary}</p>
      <p className="text-muted-foreground">
        Up to 500 recent runs from 30 days. Each parent task counts once per group. New instructions require
        your approval and apply across projects.
      </p>
      {trialItem && receipt && (
        <p role="status" key={trialChange}>
          {trialItem.targetName ?? trialItem.target} · {receipt.slice(trialItem.id.length + 1)}
        </p>
      )}
      {data &&
        checks.map(({ item, result }) => (
          <button
            type="button"
            key={item.id}
            className="rounded-md border px-3 py-2 text-left hover:bg-muted"
            onClick={() => onReview(item)}
          >
            <strong>{item.targetName ?? item.target}</strong> · {result.after.n} matched pairs ·{" "}
            {result.change > 0 ? "+" : ""}
            {result.change} percentage points
            <span className="block text-muted-foreground">{result.message}</span>
          </button>
        ))}
      {pending.slice(0, more ? pending.length : 4).map(({ pattern, title, agent }) => (
        <details key={pattern.id} className="rounded-md border px-3 py-2">
          <summary className="cursor-pointer break-words">
            {title} · {pattern.occurrences} of {pattern.all} tasks
          </summary>
          <div className="mt-2 grid gap-2">
            <p>{pattern.guidance}</p>
            <ul className="grid gap-1 text-muted-foreground">
              {pattern.evidence.map((id) => {
                const task = tasks.find((t) => t.id === id);
                return (
                  <li key={id}>
                    <Link
                      to="/orbit/work"
                      search={{ tab: "board" }}
                      hash={id}
                      className="underline underline-offset-2"
                    >
                      {task?.title ?? id}
                    </Link>{" "}
                    {task?.rating ? " · " + task.rating + "/5" : ""}
                  </li>
                );
              })}
            </ul>
            {pattern.skills.length > 0 && (
              <p>
                These skills were supplied in every example. Choose a relevant skill to review. The records
                cannot establish which procedure caused the result.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {pattern.skills.map((id) => (
                <MacReviewAction
                  key={id}
                  label={"Draft skill improvement · " + id.slice(4)}
                  target={id}
                  revision={pattern.id}
                  submit={() => review(pattern, "skill", id)}
                />
              ))}
              <MacReviewAction
                label="Draft agent improvement"
                target={agent.name}
                revision={pattern.id}
                submit={() => review(pattern, "soul")}
              />
            </div>
          </div>
        </details>
      ))}
      {pending.length > 4 && (
        <button type="button" className="text-left underline" onClick={() => setMore(!more)}>
          {more ? "Show fewer" : "Show all recommendations"}
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

export function MatchedResults({ comparison }: { comparison: Comparison }) {
  const { before, after, message, enough, change } = finding(comparison);
  const format = (n: number | null) => (n === null ? "—" : n.toLocaleString());
  const seconds = (n: number | null) => (n === null ? "—" : Math.round(n / 1000) + "s");
  const summary =
    message +
    " " +
    after.n +
    " matched pairs. " +
    before.good +
    " satisfactory before and " +
    after.good +
    " after.";
  useVoiceActions([{ phrases: ["read matched results"], run: () => summary }]);
  return (
    <section className="space-y-2 text-xs">
      <h3 className="text-sm font-medium">Matched outcomes</h3>
      <p>
        {message}{" "}
        {enough && (
          <strong>
            {change > 0 ? "+" : ""}
            {change} percentage points
          </strong>
        )}
      </p>
      <p className="text-muted-foreground">
        {comparison.before.length} eligible before · {comparison.after.length} after · {after.n} pairs. Each
        pair matches project, agent, work category, provider account and model. Only recorded revisions count.
      </p>
      {after.n > 0 && (
        <table className="w-full text-left tabular-nums">
          <thead>
            <tr>
              <th>Measure</th>
              <th>Before</th>
              <th>After</th>
            </tr>
          </thead>
          <tbody>
            {[
              ["Satisfactory", before.good, after.good],
              ["First pass", before.first, after.first],
              ["Verified", before.verified, after.verified],
              ["Intervention", before.help, after.help],
              ["Failed or rated low", before.failed, after.failed],
              ["Mean time", seconds(before.duration), seconds(after.duration)],
              ["Mean tokens", format(before.tokens), format(after.tokens)],
            ].map(([label, a, b]) => (
              <tr className="border-t" key={label}>
                <td className="py-1">{label}</td>
                <td>{a}</td>
                <td>{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-muted-foreground">
        Satisfactory means completed without recorded corrections or low ratings. Comparisons are
        observational. Missing measurements are excluded from averages.
      </p>
    </section>
  );
}
