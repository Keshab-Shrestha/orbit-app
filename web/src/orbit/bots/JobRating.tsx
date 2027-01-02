import type { EnvironmentId } from "@orbit/contracts";
import { ThumbsUp, Wrench } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useComposerHandleContext } from "../../composerHandleContext";
import { showToast } from "../knowledge/Toast";
import { botRequest, jobState, useOpenThread, type Bot, type BotJob } from "./useBots";

/** The owner says if a finished job is good. Only this counts as success: a job without a rating counts as not rated. */
export function JobRating({ bot, job, environmentId }: { readonly bot: Bot; readonly job: BotJob; readonly environmentId: EnvironmentId }) {
  const open = useOpenThread(environmentId);
  const composer = useComposerHandleContext();
  const [busy, setBusy] = useState(false);
  if (job.status !== "approved" || jobState(job) !== "idle" || !job.parts.every((part) => part.state === "completed")) return null;
  const rate = async (rating: "good" | "fix") => {
    setBusy(true);
    try {
      // A second press takes the rating back.
      const next = job.rating === rating ? "none" : rating;
      await botRequest({ action: "rate", project: bot.project, job: job.id, rating: next });
      if (next === "fix") {
        open(job.thread, `"${job.title}" needs a fix: `);
        // The owner types the reason next, so the cursor goes after the text once the message box shows it.
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => composer?.current?.focusAtEnd()));
      }
    } catch (cause) {
      showToast({ text: cause instanceof Error ? cause.message : "The rating was not saved.", tone: "error" });
    }
    setBusy(false);
  };
  return (
    <div className="job-rating" role="group" aria-label={`Rate ${job.title}`}>
      <Button size="orbit" variant={job.rating === "good" ? "default" : "outline"} aria-pressed={job.rating === "good"} disabled={busy} onClick={() => void rate("good")}><ThumbsUp aria-hidden />Good</Button>
      <Button size="orbit" variant={job.rating === "fix" ? "default" : "outline"} aria-pressed={job.rating === "fix"} disabled={busy} onClick={() => void rate("fix")}><Wrench aria-hidden />Needs fix</Button>
    </div>
  );
}
