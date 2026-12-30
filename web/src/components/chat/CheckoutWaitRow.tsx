import type { EnvironmentId, ThreadId } from "@orbit/contracts";
import { scopeThreadRef } from "@orbit/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { ClockIcon } from "lucide-react";
import { useThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import "./liveStep.css";

/** Says which chat uses the folder, so that a chat that waits does not look stuck. */
export function CheckoutWaitRow({
  environmentId,
  folder,
  blocker,
}: {
  readonly environmentId: EnvironmentId;
  readonly folder: string | null;
  readonly blocker: string;
}) {
  const navigate = useNavigate();
  const ref = scopeThreadRef(environmentId, blocker as ThreadId);
  const chat = useThreadShell(ref);
  const needsYou = chat?.hasPendingApprovals || chat?.hasPendingUserInput;
  return (
    <div className="chat-content-lane pb-4">
      <div className="checkout-wait" role="status">
        <ClockIcon aria-hidden className="size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {chat ? <>Waiting for “{chat.title}”</> : "Waiting for other work in this folder"}
          </p>
          <p className="text-muted-foreground">
            {needsYou
              ? "That chat needs your answer first."
              : `One chat at a time can edit ${folder ?? "a folder"}. This chat starts by itself.`}
          </p>
        </div>
        {chat ? (
          <Button
            size="sm"
            variant={needsYou ? "default" : "outline"}
            onClick={() =>
              void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) })
            }
          >
            {needsYou ? "Answer it" : "Open that chat"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
