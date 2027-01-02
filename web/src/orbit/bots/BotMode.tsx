import type { ProviderInteractionMode } from "@orbit/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Segments } from "./Segments";
import type { Bot } from "./useBots";
import "./bots.css";

const MODES: ReadonlyArray<readonly [ProviderInteractionMode, string, string]> = [
  ["plan", "Plan", "The bot asks what you need and writes a brief. No work starts."],
  ["default", "Build", "The bot gives the work to its workers."],
];

/** A worker gets the mode of this chat when its part starts, so a chat with parts in progress stays in Build. */
export const hasPartsInProgress = (bot: Bot, thread: string): boolean =>
  bot.jobs.some((job) => job.thread === thread && job.status === "approved" &&
    job.parts.some((part) => part.state === "queued" || part.state === "running" || part.retrying));

/** Plan or Build, for the next message to the bot. */
export function BotModeSwitch({ mode, busy, onChange }: {
  readonly mode: ProviderInteractionMode;
  /** Workers of this chat are busy, so Plan waits. */
  readonly busy: boolean;
  readonly onChange: (mode: ProviderInteractionMode) => void;
}) {
  return (
    <Segments label="Mode of the bot" value={mode} onChange={onChange} items={MODES.map(([key, label, help]) => {
      const blocked = key === "plan" && busy;
      return { key, label, disabled: blocked, title: blocked ? "Workers of this chat are busy. Open a new chat to plan the next job." : help };
    })} />
  );
}

/** Stands below the brief of the bot. Build starts the work that the brief describes. */
export function BotBrief({ onBuild }: { readonly onBuild: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const build = async () => {
    setBusy(true);
    await onBuild();
    setBusy(false);
  };
  return (
    <section className="bot-plan chat-content-lane" aria-label="Brief">
      <div>
        <footer>
          <Button size="orbit" disabled={busy} onClick={() => void build()}>Build</Button>
          <small>Or write below what to change in the brief.</small>
        </footer>
      </div>
    </section>
  );
}
