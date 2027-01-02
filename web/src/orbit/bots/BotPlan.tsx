import type { EnvironmentId, Goal, ThreadId } from "@orbit/contracts";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { goalErrorText, isBotPlan } from "../helpers/goalModel";
import { useGoals } from "../helpers/useGoals";
import { nameHue } from "../../sky/hues";
import { Face } from "./BotFace";
import { PromisedProof } from "./Proof";
import { refreshBots, useBotOfChat } from "./useBots";
import { useWorkerKinds } from "./workerKinds";
import "./bots.css";

/** The plan that waits for the owner in this chat, or null. A supervised project has its own review on the Board. */
export function useBotPlan(environmentId: EnvironmentId, threadId: ThreadId | null): Goal | null {
  const { goals } = useGoals(environmentId);
  return goals.findLast((goal) => goal.managerThreadId === threadId && isBotPlan(goal)) ?? null;
}

/** The plan of the bot at the end of its chat. No work starts before Approve. */
export function BotPlan({ goal, environmentId }: { readonly goal: Goal; readonly environmentId: EnvironmentId }) {
  const { refresh } = useGoals(environmentId);
  const bot = useBotOfChat(goal.managerThreadId);
  const kindOf = useWorkerKinds();
  const job = bot?.jobs.find((row) => row.id === goal.goalTaskId);
  const title = job?.title;
  const approve = useAtomCommand(serverEnvironment.approveGoal, { label: "plan approve", reportFailure: false });
  const stop = useAtomCommand(serverEnvironment.stopGoal, { label: "plan stop", reportFailure: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The name of the job comes with the bots, so ask at once and again after a decision.
  useEffect(() => {
    refreshBots();
    return refreshBots;
  }, []);
  const decide = async (command: typeof approve | typeof stop) => {
    setBusy(true);
    setError("");
    const result = await command({ environmentId, input: { goalTaskId: goal.goalTaskId } });
    setBusy(false);
    if (result._tag === "Failure") setError(goalErrorText(result.cause));
    refresh();
  };
  return (
    <section className="bot-plan chat-content-lane" aria-label="Plan">
      <div>
        <h3>{title ?? "Plan"}<small>{goal.portions.length === 1 ? "1 part" : `${goal.portions.length} parts`}</small></h3>
        <ol>{goal.portions.map((part, index) => (
          <li key={index}>
            <details><summary><Face kind={kindOf(part.agentId)} hue={nameHue(part.agentName)} size={22} /><b>{part.title}</b><small>{part.agentName}</small>{part.proof && <PromisedProof proof={part.proof} />}</summary>
              <p>{part.instructions}</p>
              {part.dependsOn?.length ? <p>Starts after part {part.dependsOn.map((position) => position + 1).join(" and ")}.</p> : null}
            </details>
          </li>
        ))}</ol>
        {job?.risks?.length ? <p>This plan waits for you. {job.risks.join(". ")}.</p> : null}
        {error && <p role="alert">{error}</p>}
        <footer>
          <Button size="orbit" disabled={busy} onClick={() => void decide(approve)}>Approve</Button>
          <Button size="orbit" variant="outline" disabled={busy} onClick={() => void decide(stop)}>Drop it</Button>
          <small>Or write below what to change.</small>
        </footer>
      </div>
    </section>
  );
}
