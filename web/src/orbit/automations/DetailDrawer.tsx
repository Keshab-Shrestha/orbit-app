import { X } from "lucide-react";

import type { Workflow } from "../api";
import { Button } from "../../components/ui/button";
import { IconButton, KeyValue, Mono } from "../ui";
import { formatRunTime, triggerWords } from "./format";
import { TRIGGER_ID } from "./geometry";

export interface DetailDrawerProps {
  readonly workflow: Workflow;
  /** "trigger" or a step id. */
  readonly nodeId: string;
  readonly agentName: (agentId: string) => string;
  readonly editable: boolean;
  readonly onEdit: () => void;
  readonly onClose: () => void;
}

/** Side drawer that shows one node in full: the whole task text, never cut. */
export function DetailDrawer({ workflow, nodeId, agentName, editable, onEdit, onClose }: DetailDrawerProps) {
  const stepIndex = workflow.steps.findIndex((step) => step.id === nodeId);
  const step = stepIndex >= 0 ? workflow.steps[stepIndex] : undefined;
  const words = triggerWords(workflow.trigger);
  const title = nodeId === TRIGGER_ID ? "Trigger" : `Step ${stepIndex + 1}`;
  return (
    <aside
      aria-label={`${title} detail`}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
      className="flex h-full w-[320px] shrink-0 flex-col @max-[60rem]/automation:w-full gap-4 overflow-y-auto border-l border-[var(--orbit-border)] bg-[var(--orbit-bg)] p-4"
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-[length:var(--orbit-text-reading)] font-semibold">{title}</h2>
        <IconButton label="Close detail" onClick={onClose}>
          <X aria-hidden="true" />
        </IconButton>
      </header>
      {step ? (
        <>
          <KeyValue items={[{ key: "Agent", value: <Mono>{agentName(step.agentId)}</Mono> }]} />
          <div className="flex flex-col gap-1.5">
            <p className="text-[length:var(--orbit-text-caption)] font-medium text-[var(--orbit-fg-2)]">Task</p>
            <p className="whitespace-pre-wrap break-words text-[length:var(--orbit-text-body)] leading-5">
              {step.prompt === "" ? "No task yet." : step.prompt}
            </p>
          </div>
        </>
      ) : (
        <KeyValue
          items={[
            { key: "Runs", value: words.mono ? <>When <Mono>{words.mono}</Mono></> : words.text },
            { key: "Last run", value: formatRunTime(workflow.lastRunAt) },
          ]}
        />
      )}
      {editable ? (
        <Button size="orbit" variant="outline" onClick={onEdit} className="w-fit">
          Edit
        </Button>
      ) : null}
    </aside>
  );
}
