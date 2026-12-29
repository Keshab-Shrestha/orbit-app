import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
} from "@orbit/client-runtime/state/thread-requests";
import { memo, use } from "react";
import { AskCard } from "../../orbit/chat/AskCard";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { TimelineRowCtx } from "./timelineRowContext";

const APPROVAL_PRESENTATION = {
  command: { label: "Command approval", question: "Run this command?", detailLabel: "Command" },
  "file-change": {
    label: "File change approval",
    question: "Change this file?",
    detailLabel: "File change",
  },
  "file-read": {
    label: "File read approval",
    question: "Read this file?",
    detailLabel: "File to read",
  },
  permission: {
    label: "App permission approval",
    question: "Allow this app action?",
    detailLabel: "Permission request",
  },
  "mcp-elicitation": {
    label: "App access approval",
    question: "Allow access to this app?",
    detailLabel: "App access request",
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { label: string; question: string; detailLabel: string }
>;

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
}: {
  approval: PendingApproval;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const canRespond = approval.responseCapability === "live";
  const detail = approval.detail || presentation.label;
  return (
    <AskCard
      ariaLabel={presentation.label}
      dataItemType="approval_request"
      title={presentation.question}
      defaultOpen
      footer={
        canRespond && onRespondToApproval ? (
          <ComposerPendingApprovalActions
            presentation="card"
            requestId={approval.requestId}
            disabled={!canOperateThread}
            isResponding={respondingRequestIds.includes(approval.requestId)}
            canRespond={canRespond}
            options={approval.options}
            onRespondToApproval={onRespondToApproval}
          />
        ) : null
      }
    >
      <code
        aria-label={presentation.detailLabel}
        className="orbit-ask__code select-text"
        data-approval-detail="complete"
        tabIndex={0}
      >
        {detail}
      </code>
      {approval.appName ? <span className="wrap-anywhere">{approval.appName}</span> : null}
      {approval.reason ? <span className="select-text wrap-anywhere">{approval.reason}</span> : null}
      {canRespond ? null : (
        <span className="text-warning">
          Provider process is gone. Interrupt or restart the run to respond.
        </span>
      )}
      {approval.fullAccessOverride ? (
        <Popover>
          <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
            {FULL_ACCESS_OVERRIDE_QUESTION}
          </PopoverTrigger>
          <PopoverPopup
            aria-label={FULL_ACCESS_OVERRIDE_QUESTION}
            tooltipStyle
            side="top"
            className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
          >
            {fullAccessOverrideExplanation(approval.fullAccessOverride)}
          </PopoverPopup>
        </Popover>
      ) : null}
    </AskCard>
  );
});
