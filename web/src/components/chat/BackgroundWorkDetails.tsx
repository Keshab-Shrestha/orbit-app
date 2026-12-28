import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { useConfirmedAction } from "../../orbit/voice/useConfirmedShortcut";
import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ThreadId,
} from "@orbit/contracts";
import type { ThreadStructure } from "@orbit/client-runtime/state/shell";
import { useState } from "react";

import { InlineButton } from "../ui/button";
import { useContext, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { BackgroundSlot } from "./ThreadNow";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import { ShellCommandBlock } from "./ShellCommandBlock";

export function BackgroundWorkDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly stopDisabled: boolean;
  readonly stopping: boolean;
  readonly onStop: () => Promise<boolean>;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const [open, setOpen] = useState(false);
  const streamsOutput = useCommandOutputStreaming(props.environmentId);
  const revision = JSON.stringify([props.environmentId, props.threadId, props.tasks.map(task =>
    [task.taskId, task.sourceThreadId, task.itemId, task.kind, task.kind === "subagent" && task.childThreadId, task.awaited])]);
  useVoiceTarget(revision);
  const status = props.tasks.map((task, index) => (index + 1) + ". " + task.kind.replaceAll("_", " ") +
    (task.awaited ? ". Waiting." : ". Running.")).join(" ");
  useVoiceActions([
    { phrases: ["read background tasks", "what is running in this chat"], run: () =>
      props.stopping ? "Stop requested. " + status : status },
    { phrases: ["show background details", "open background details"], run: () => {
      setOpen(true);
      return status + " Commands and output are on screen.";
    } },
    ...(open ? [{ phrases: ["close background details"], run: () => {
      setOpen(false);
      return "Closed background details.";
    } }] : []),
    ...props.tasks.flatMap((task, index) => {
      const child = task.kind === "subagent" && task.childThreadId;
      return child ? [{ phrases: ["open background agent " + (index + 1)], run: () => {
        setOpen(false);
        props.onOpenThread(child);
        return "Opening agent " + (index + 1);
      } }] : [];
    }),
    ...(props.stopDisabled ? [{ phrases: ["stop background work", "stop background tasks"], run: () =>
      props.stopping ? "Stop already requested." : "Stop is unavailable. Check the active turn and chat permissions." }] : []),
  ]);
  useConfirmedAction("background.stop", ["stop background work", "stop background tasks"], props.stopDisabled ? null : {
    revision, preview: "Request a stop for all " + props.tasks.length + " background tasks in this chat only?",
    confirm: "background stop",
    execute: async () => {
      if (!await props.onStop()) return "Could not request a stop. Check this chat.";
      return "Stop requested. Check this chat for remaining tasks or errors.";
    },
  });
  const slot = useContext(BackgroundSlot);
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); toggle.current?.focus(); };
  const details = open && (
    <section id={id} aria-label="Background work"
      onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}
      className="mb-2 max-h-[min(36dvh,22rem)] overflow-y-auto rounded-xl border border-border bg-card/80 p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
        <span>{props.tasks.length} background {props.tasks.length === 1 ? "task" : "tasks"}</span>
        <InlineButton onClick={close}>Close</InlineButton>
      </div>
          <div className="space-y-5">
            {props.tasks.map((task, index) => {
              const item = props.turnItems.findLast((candidate) =>
                task.itemId === undefined
                  ? (candidate.nativeItemRef?.nativeId || candidate.id) === task.taskId
                  : candidate.id === task.itemId,
              );
              const command =
                task.command ?? (item?.type === "command_execution" ? item.input : undefined);
              const description = task.description?.trim();
              const title =
                description && description !== command?.trim()
                  ? description
                  : command
                    ? "Command"
                    : task.kind.replaceAll("_", " ");
              const itemId =
                task.itemId ?? (item?.type === "command_execution" ? item.id : undefined);
              const childThreadId = task.kind === "subagent" ? task.childThreadId : undefined;
              return (
                <section key={task.taskId} className="space-y-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <h3 className="font-medium">{index + 1} · {title}</h3>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {task.awaited ? "Waiting" : "Running"}
                    </span>
                  </div>
                  {command ? (
                    <div className="rounded-md border border-border bg-muted/20 p-3 font-mono text-xs whitespace-pre-wrap break-words">
                      <ShellCommandBlock command={command} />
                    </div>
                  ) : null}
                  {itemId && streamsOutput && item?.status === "running" ? (
                    <div className="font-mono text-xs whitespace-pre-wrap break-words">
                      <CommandOutputPanel
                        environmentId={props.environmentId}
                        threadId={task.sourceThreadId ?? item?.threadId ?? props.threadId}
                        itemId={itemId}
                      />
                    </div>
                  ) : null}
                  {childThreadId ? (
                    <InlineButton
                      onClick={() => {
                        setOpen(false);
                        props.onOpenThread(childThreadId);
                      }}
                    >
                      Open thread
                    </InlineButton>
                  ) : null}
                </section>
              );
            })}
          </div>
    </section>
  );
  return <>
    <InlineButton ref={toggle} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(value => !value)}>Details</InlineButton>
    {slot ? createPortal(details, slot) : details}
  </>;
}
