import { useId } from "react";

import { Switch } from "../../components/ui/switch";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";

// ADR-116. One switch: use the owner's facts in task runs. Off by default. The facts go to the model provider of the run, so the text says so.

export function MemoryRecallToggle() {
  const on = useClientSettings((settings) => settings.useMemoryInRuns);
  const labelId = useId();
  const hintId = useId();
  return (
    <div className="flex items-start justify-between gap-4 border-t border-border p-4" data-testid="memory-recall-toggle">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-[length:var(--orbit-text-body)] font-medium text-[var(--orbit-fg)]">
          Use my memory in task runs
        </span>
        <span id={hintId} className="text-[length:var(--text-xs)] leading-relaxed text-[var(--orbit-fg-2)]">
          It covers task runs and workflows, not normal chats. A run started here gets up to 8 of your facts, the ones that match its task first, in about 1,500 characters. They are sent to the model that runs the task. Saved on this device.
        </span>
      </div>
      <Switch aria-labelledby={labelId} aria-describedby={hintId} checked={on} onCheckedChange={(next) => updateClientSettings({ useMemoryInRuns: next })} />
    </div>
  );
}
