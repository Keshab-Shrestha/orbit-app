import { useLayoutEffect, useState } from "react";
import { VoiceConfirmation } from "../voice/confirmation";
import { useVoiceActions, useVoiceTarget } from "../voice/voiceActions";
import { triggerWords } from "./format";
import { STATE_WORD } from "./model";
import type { ToolbarProps } from "./Toolbar";

export function useAutomationCommands(props: ToolbarProps) {
  const { item, run, canRun = true, launching, confirmingDelete, onRun, onToggle, onEdit } = props;
  const [gate] = useState(() => new VoiceConfirmation());
  const running = Boolean(launching || run?.running);
  const trigger = triggerWords(item.workflow.trigger);
  const summary = [item.name, STATE_WORD[item.state], trigger.text, trigger.mono,
    item.workflow.steps.length + " steps", running ? "Running" : item.lastResult].filter(Boolean).join(". ");
  const revision = JSON.stringify([item.kind, item.id, item.workflow, item.enabled, running, canRun, confirmingDelete]);
  useVoiceTarget(revision);
  useLayoutEffect(() => () => gate.cancel(), [gate, revision]);
  const change = item.enabled ? "Pause" : "Enable";
  const available = !confirmingDelete && !running;
  useVoiceActions([
    { phrases: ["automation status", "read automation", "read trigger"], run: () => summary },
    ...(available && item.editable ? [{ phrases: ["edit automation"], run: () => {
      gate.cancel();
      onEdit();
      return "Editing " + item.name;
    } }] : []),
    ...(available ? [
      { phrases: [change + " this automation", change + " this workflow"], run: () => {
        gate.request("toggle" + revision);
        return change + " future triggers for " + summary + ". Say confirm automation change or cancel automation change.";
      } },
      { phrases: ["confirm automation change"], run: () => {
        if (!gate.consume("toggle" + revision)) return "Review the automation again first.";
        onToggle();
        return change + " requested for " + item.name + ". Check automation status.";
      } },
    ] : []),
    ...(available && item.editable && canRun && item.workflow.steps.length > 0 ? [
      { phrases: ["run this workflow", "test this automation"], run: () => {
        gate.request("run" + revision);
        return "Start " + summary + ". Configured steps can have external effects. Say confirm workflow run or cancel automation change.";
      } },
      { phrases: ["confirm workflow run"], run: () => {
        if (!gate.consume("run" + revision)) return "Review the workflow again first.";
        onRun();
        return "Run requested for " + item.name + ". Check automation history.";
      } },
    ] : []),
    { phrases: ["cancel automation change"], run: () => { gate.cancel(); return "Preview canceled."; } },
  ]);
  return () => gate.cancel();
}
