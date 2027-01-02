import { useState, type ComponentProps, type ReactNode } from "react";
import { BotFace } from "../orbit/bots/BotFace";
import { Segments } from "../orbit/bots/Segments";
import { botLine, botState, jobState, STATE_WORDS, useBots, type Bot } from "../orbit/bots/useBots";
import { LiveTeam } from "../orbit/helpers/LiveTeam";
import type { Agent } from "../orbit/api";

const VIEWS = [{ key: "sky", label: "Bots and workers" }, { key: "chart", label: "Chart and tasks" }] as const;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Bots with open work come first, then bots with chats. */
const rank = (bot: Bot) => (botState(bot) === "idle" ? 0 : 1000) + bot.chats.length;

/** The bots of your projects, then all workers. */
export function TeamSky(props: ComponentProps<typeof LiveTeam> & { readonly openBot: (project: string) => void; readonly children: ReactNode }) {
  const { agents, tasks, loads, openBot, children } = props;
  const [view, setView] = useState<"sky" | "chart">("sky");
  const bots = useBots().toSorted((a, b) => rank(b) - rank(a));
  const job = new Map(bots.flatMap((bot) => bot.jobs.filter((row) => row.open).flatMap((row) =>
    row.parts.filter((part) => part.state === "running").map((part) => [part.agent, bot.projectName] as const))));
  const isBusy = (agent: Agent) => agent.status !== "paused" && (job.has(agent.id) || agent.status === "working" || !!loads.get(agent.id)?.active);
  const plans = bots.flatMap((bot) => bot.jobs).filter((row) => jobState(row) === "waiting").length;
  const needsYou = new Set(tasks.filter((task) => task.state === "needs-you").map((task) => task.agentId));
  // The same order as the list in the rail, so one worker never shows two states.
  const stateOf = (agent: Agent) =>
    agent.status === "paused" ? "paused" : needsYou.has(agent.id) ? "waiting" : isBusy(agent) ? "working" : agent.status === "failed" ? "failed" : "idle";
  const count = (state: ReturnType<typeof stateOf>) => agents.filter((agent) => stateOf(agent) === state).length;
  const needs = count("waiting");
  return (
    <>
      <div className="sky-bar">
        <Segments label="Team view" value={view} onChange={setView} items={VIEWS} />
        <span className="sky-key" data-state="working">{count("working")} working</span>
        {needs > 0 && <span className="sky-key" data-state="waiting">{needs} {needs === 1 ? "needs" : "need"} you</span>}
        {plans > 0 && <span className="sky-key" data-state="waiting">{plural(plans, "plan")} for you</span>}
        <span className="sky-key">{count("idle")} free</span>
      </div>
      {view === "chart" ? <LiveTeam {...props} /> : (
        <>
          {bots.length > 0 && (
            <section className="crew" aria-label="Project bots">
              <header><h2>Project bots</h2><p>One for each project. A bot plans the work and gives parts to workers.</p></header>
              <ul>{bots.map((bot) => {
                const state = botState(bot);
                return (
                  <li key={bot.project}><button type="button" onClick={() => openBot(bot.project)}>
                    <BotFace bot={bot} size={40} mood={state === "working" ? "working" : "still"} />
                    <span>
                      <b>{bot.name}</b>
                      <small>{[botLine(bot) ?? "No open work", bot.chats.length && plural(bot.chats.length, "chat")].filter(Boolean).join(" · ")}</small>
                    </span>
                    {state !== "idle" && <small data-state={state}>{STATE_WORDS[state]}</small>}
                  </button></li>
                );
              })}</ul>
            </section>
          )}
          {children}
        </>
      )}
    </>
  );
}
