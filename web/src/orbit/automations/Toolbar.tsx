import { useAutomationCommands } from "./useAutomationCommands";
import { Copy, Pencil, Play, Power, Trash2 } from "lucide-react";
import type { ComponentType, ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { StatusDot } from "../ui";
import { RESULT_WORD } from "./format";
import { STATE_TONE, STATE_WORD, type AutomationItem } from "./model";
import type { RunSummary } from "./useRun";

function ToolButton({
  icon: Icon,
  children,
  className,
  ...props
}: {
  readonly icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  readonly children: ReactNode;
  readonly className?: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly title?: string;
}) {
  return (
    <Button size="orbit" variant="ghost" className={className} {...props}>
      <Icon aria-hidden={true} className="size-4" />
      {children}
    </Button>
  );
}

export interface ToolbarProps {
  readonly item: AutomationItem;
  readonly run: RunSummary | null;
  /** False when nothing can start an automation. The Run button is then hidden. */
  readonly canRun?: boolean;
  readonly launching?: boolean;
  readonly confirmingDelete: boolean;
  readonly onRun: () => void;
  readonly onToggle: () => void;
  readonly onEdit: () => void;
  readonly onDuplicate: () => void;
  readonly onAskDelete: () => void;
  readonly onConfirmDelete: () => void;
  readonly onCancelDelete: () => void;
  readonly onClearRun: () => void;
}

/** The floating bar on the canvas: name, state and the actions. */
export function Toolbar(props: ToolbarProps) {
  const cancelPreview = useAutomationCommands(props);
  const {
  item,
  run,
  canRun = true,
  launching = false,
  confirmingDelete,
  onRun,
  onToggle,
  onEdit,
  onDuplicate,
  onAskDelete,
  onConfirmDelete,
  onCancelDelete,
  onClearRun,
  } = props;
  const running = launching || run?.running === true;
  const noSteps = item.workflow.steps.length === 0;
  return (
    <div
      role="toolbar"
      onClickCapture={cancelPreview}
      aria-label={`Actions for ${item.name}`}
      onKeyDown={(event) => {
        if (event.key === "Escape" && confirmingDelete) onCancelDelete();
      }}
      className="flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-(--surface-radius) border border-(--surface-border) bg-popover px-2.5 py-1"
    >
      <div className="flex min-w-0 items-center gap-3">
        <h2 className="max-w-[260px] min-w-0 truncate text-[length:var(--orbit-text-reading)] font-semibold" title={item.name}>
          {item.name}
        </h2>
        <StatusDot tone={STATE_TONE[item.state]} label={STATE_WORD[item.state]} className="shrink-0" />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {item.editable && canRun ? (
          <ToolButton
            icon={Play}
            onClick={onRun}
            disabled={running || noSteps}
            title={noSteps ? "Add a step to run it" : "Test run"}
          >
            {running ? "Running" : "Run"}
          </ToolButton>
        ) : null}
        {item.editable && <ToolButton icon={Pencil} onClick={onEdit}>Edit</ToolButton>}
        {noSteps && <span className="text-xs text-muted-foreground">Add a step to run</span>}
        <details className="min-w-0">
          <summary className="cursor-pointer rounded-md px-2 py-1.5 text-sm font-medium hover:bg-muted">More</summary>
          <div className="flex flex-wrap items-center gap-1 border-t pt-1">
            <ToolButton icon={Power} onClick={onToggle}>{item.enabled ? "Turn off" : "Turn on"}</ToolButton>
            {item.editable && <ToolButton icon={Copy} onClick={onDuplicate}>Duplicate</ToolButton>}
        {confirmingDelete ? (
          <span className="ml-1 flex items-center gap-1" role="group" aria-label="Confirm delete">
            <span className="px-1 text-[length:var(--orbit-text-body)] text-[var(--orbit-danger)]">Delete it?</span>
            <Button size="orbit" variant="destructive" onClick={onConfirmDelete}>
              Delete
            </Button>
            <Button size="orbit" variant="outline" onClick={onCancelDelete}>
              Cancel
            </Button>
          </span>
        ) : (
          <ToolButton icon={Trash2} onClick={onAskDelete}>
            Delete
          </ToolButton>
        )}
          </div>
        </details>
      </div>
      {run && !run.running && run.result ? (
        <div className="flex items-center gap-2 pr-2" role="status">
          <StatusDot
            tone={run.result === "ok" ? "success" : "danger"}
            label={`Test run: ${RESULT_WORD[run.result]}`}
          />
          <button type="button" onClick={onClearRun} className="cursor-pointer text-[length:var(--orbit-text-caption)] text-[var(--orbit-fg-2)] underline outline-none hover:text-[var(--orbit-fg)] focus-visible:ring-2 focus-visible:ring-[var(--orbit-fg)]">
            Clear
          </button>
        </div>
      ) : null}
      {run?.error ? (
        <p role="alert" className="pr-2 text-[length:var(--orbit-text-caption)] text-[var(--orbit-danger)]">
          {run.error}
        </p>
      ) : null}
    </div>
  );
}
