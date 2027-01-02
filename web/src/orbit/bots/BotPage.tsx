import type { EnvironmentId } from "@orbit/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { SidebarInset } from "../../components/ui/sidebar";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { RouteSurface } from "../../synara/RouteSurface";
import { BotFace } from "./BotFace";
import { Jobs, Notes, Setup } from "./BotWindow";
import { Segments, type Segment } from "./Segments";
import { botState, STATE_WORDS, useBots, useOpenBotChat, useOpenThread } from "./useBots";
import "./bots.css";

type Tab = "talk" | "jobs" | "notes" | "setup";
const TABS: ReadonlyArray<Segment<Tab>> = [{ key: "talk", label: "Talk" }, { key: "jobs", label: "Jobs" }, { key: "notes", label: "Notes" }, { key: "setup", label: "Setup" }];

/** The bot's own page: project home, not a chat. Project notes stay here; manager profile travels with the manager. */
export function BotPage({ project }: { readonly project?: string }) {
  const bots = useBots();
  const openBot = useOpenBotChat();
  const environmentId = usePrimaryEnvironmentId();
  const openThread = useOpenThread((environmentId ?? "") as EnvironmentId);
  const [tab, setTab] = useState<Tab>("talk");
  const bot = bots.find((row) => row.project === project) ?? bots[0];
  if (!bot) return <div className="bot-page"><h2>Bots</h2><p>No bots yet. Create one from Crew, then it gets its own page here.</p></div>;
  const thread = bot.chats[bot.chats.length - 1] ?? bot.project;
  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none"><RouteSurface><div className="bot-board"><div>
      <header className="flex items-center gap-3 pb-4">
        <BotFace bot={bot} size={44} mood="awake" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold">{bot.name}</h1>
          <p className="text-sm text-muted-foreground">{bot.projectName} · {STATE_WORDS[botState(bot)]}</p>
        </div>
        <Button size="orbit" onClick={() => void openBot(bot.project)}>New chat</Button>
      </header>
      <Segments isPages label="Bot" value={tab} items={TABS} onChange={setTab} />
      <div key={tab} className="bot-tab">
      {tab === "talk" && (
        <div className="bot-page">
          <h2>Talk</h2>
          <p>Each chat is a fresh session with this bot. Notes, jobs and decisions carry over; old transcripts do not, so tokens stay low.</p>
          {bot.chats.length === 0 ? <p>No chats yet.</p> : (
            <ul>{[...bot.chats].reverse().map((chat, index) => (
              <li key={chat}><button type="button" className="w-full rounded-lg px-3 py-2 text-left hover:bg-muted" onClick={() => environmentId && openThread(chat)}>
                {index === 0 ? "Latest chat" : `Chat ${bot.chats.length - index}`} <small className="text-muted-foreground">{chat.slice(0, 8)}</small>
              </button></li>
            ))}</ul>
          )}
        </div>
      )}
      {tab === "jobs" && environmentId && <Jobs bot={bot} thread={thread} environmentId={environmentId as EnvironmentId} />}
      {tab === "notes" && environmentId && <Notes bot={bot} environmentId={environmentId as EnvironmentId} />}
      {tab === "setup" && <Setup key={bot.project} bot={bot} />}
      </div>
    </div></div></RouteSurface></SidebarInset>
  );
}
