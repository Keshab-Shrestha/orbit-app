import { Link } from "@tanstack/react-router";
import { PackageCheck } from "lucide-react";
import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import type { DeliveryLine, DeliveryReport } from "@orbit/shared/projectDelivery";

import { useGoalDelivery } from "../../orbit/helpers/useGoalDelivery";
import { useGoalOfChat } from "../../orbit/helpers/useGoalOfChat";
import { StatusDot, type OrbitStatusTone } from "../../orbit/ui";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

// ADR-181 (S7). The delivery of the last objective of a project, in the side panel: the verdict, and for each part its state and the label that Orbit sets from
// its chat. Verified means a check passed after the last file change. Reported done means the agent said so and no check showed it. The report is the
// same one that the CEO reads with `project_team delivery`.

/** The tone of a label in the window. */
export const deliveryTone = (label: DeliveryLine["label"]): OrbitStatusTone => {
  switch (label) {
    case "Verified":
      return "success";
    case "Reported done":
      return "warn";
    case "Check failed":
    case "Failed":
      return "danger";
    case "Working":
      return "live";
    default:
      return "idle";
  }
};

const deliverySegment: Partial<Record<DeliveryLine["label"], string>> = {
  Verified: "bg-emerald-500",
  "Reported done": "bg-amber-500",
  "Check failed": "bg-red-500",
  Failed: "bg-red-500",
  Working: "bg-sky-500",
};

/** The one line that says the verdict. */
export const verdictLine = (report: DeliveryReport): string => {
  const parts = report.lines.length;
  if (!report.complete) return "Not complete";
  return `Complete: ${report.verified} of ${parts} ${parts === 1 ? "part" : "parts"} verified`;
};

export function DeliveryView({ report, reviewTaskIds = [] }: {
  readonly report: DeliveryReport;
  readonly reviewTaskIds?: ReadonlyArray<string | null>;
}) {
  return (
    <ThreadDetailsSection headingId="thread-details-delivery-heading" title="Delivery" icon={PackageCheck}>
      <div className="flex flex-col gap-1 px-1">
        <div className="mb-1 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2">
          <p className="text-xs font-medium text-foreground">{verdictLine(report)}</p>
          {report.lines.length > 0 && <div aria-hidden className="mt-2 flex h-1 gap-0.5 overflow-hidden rounded-full">
            {report.lines.map((line, index) => (
              <span key={index} className={`min-w-0 flex-1 rounded-full ${deliverySegment[line.label] ?? "bg-muted-foreground/25"}`} />
            ))}
          </div>}
        </div>
        <ul aria-label="State of each part" className="flex flex-col">
          {report.lines.map((line, index) => (
            <li key={index} className="flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1 text-xs">
              <StatusDot tone={deliveryTone(line.label)} label={line.label} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground/85">{line.agentName}</span>
                <span className="block truncate text-2xs text-muted-foreground">{line.title}</span>
                <span className="block text-2xs text-muted-foreground [overflow-wrap:anywhere]">{line.detail}</span>
                {reviewTaskIds[index] && (
                  <Link to="/orbit/work" search={{ tab: "board" }} hash={reviewTaskIds[index]} className="mt-1 inline-block text-2xs underline underline-offset-4">
                    Open task review
                  </Link>
                )}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </ThreadDetailsSection>
  );
}

interface ThreadDeliveryPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/** Shows only when the goal of this chat has an approved split. */
export function ThreadDeliveryPanel({ environmentId, threadId }: ThreadDeliveryPanelProps) {
  const { runs, runsError, goal } = useGoalOfChat(environmentId, threadId);
  const delivery = useGoalDelivery(environmentId, goal, runs, runsError);
  const isPrimary = environmentId === usePrimaryEnvironmentId();
  const taskRun = isPrimary ? runs?.find((run) => run.threadId === threadId) : undefined;
  if (delivery === null) {
    return taskRun ? (
      <ThreadDetailsSection headingId="thread-details-delivery-heading" title="Delivery" icon={PackageCheck}>
        <Link to="/orbit/work" search={{ tab: "board" }} hash={taskRun.taskId} className="px-2.5 text-xs underline underline-offset-4">Open task review</Link>
      </ThreadDetailsSection>
    ) : null;
  }
  if (delivery.status === "ready") {
    const reviewTaskIds = isPrimary ? goal?.portions.map((portion) =>
      runs?.some((run) => run.taskId === portion.startedTaskId) ? portion.startedTaskId : null,
    ) ?? [] : [];
    return <DeliveryView report={delivery.report} reviewTaskIds={reviewTaskIds} />;
  }
  return (
    <ThreadDetailsSection headingId="thread-details-delivery-heading" title="Delivery" icon={PackageCheck}>
      <p role="status" className="px-2.5 text-xs text-muted-foreground">
        {delivery.status === "loading" ? "Loading delivery…" : "The delivery report could not be loaded."}
      </p>
    </ThreadDetailsSection>
  );
}
