import { useState, useEffect, useEffectEvent } from "react";
import {
  AuthOrchestrationOperateScope,
  type Goal,
  type EnvironmentId,
  type ListGoalsResult,
} from "@orbit/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export function TeamForecast({
  environmentId,
  goal,
}: {
  environmentId: EnvironmentId;
  goal: Goal;
}) {
  const primary = usePrimaryEnvironmentId();
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const enabled = operate && primary === environmentId && (goal.status === "approved" || !!goal.portions[0]?.supervision);
  const inspect = useAtomCommand(serverEnvironment.inspectAssignment, { reportFailure: false });
  const request = useEffectEvent((input: Parameters<typeof inspect>[0]) => inspect(input));
  const { goalTaskId, updatedAt: revision } = goal;
  const [current, setCurrent] = useState<{ revision: string; data: ListGoalsResult["forecast"] }>();
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending || disposed) return;
      pending = true;
      try {
        const response = await request({
          environmentId,
          input: { forecast: { goalTaskId, revision } },
        });
        if (!disposed)
          setCurrent({
            revision,
            data: response._tag === "Success" ? response.value.forecast : undefined,
          });
      } catch {
        if (!disposed) setCurrent(undefined);
      }
      pending = false;
    };
    const first = window.setTimeout(refresh, 250);
    const timer = window.setInterval(refresh, 20000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, environmentId, goalTaskId, revision]);
  const result = current?.revision === revision ? current.data : undefined;
  if (!enabled || !result) return null;
  return (
    <details className="team-report">
      <summary>Forecast · {result.summary}</summary>
      {result.details.map((line, i) => (
        <p className="break-words" key={i}>
          {line}
        </p>
      ))}
    </details>
  );
}
