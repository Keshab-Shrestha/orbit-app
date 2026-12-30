import { useState, type ComponentProps } from "react";
import { StationArt } from "../orbit/bots/StationArt";
import { botLine, botState, jobState, STATE_WORDS, useBots, type Bot } from "../orbit/bots/useBots";
import { LiveTeam } from "../orbit/helpers/LiveTeam";
import type { Agent } from "../orbit/api";
import { Craft } from "./Craft";
import { nameHue } from "./hues";
import type { SkySystem } from "./skyLayout";
import { SkyView } from "./SkyView";
import { agentLook } from "./teams";

/** Cards round the planet. More would hide it. */
const CARDS = 6;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Bots with open work come first, then bots with chats. */
const rank = (bot: Bot) => (botState(bot) === "idle" ? 0 : 1000) + bot.chats.length;

function toSystem(bot: Bot, agents: ReadonlyArray<Agent>): SkySystem {
  const parts = bot.jobs.filter((job) => job.open).flatMap((job) => job.parts);
  const items = parts.flatMap((part, index) => {
    const state = part.state === "running" || part.retrying ? "working" : part.state === "needs_attention" ? "failed" : null;
    const agent = agents.find((row) => row.id === part.agent);
    return state ? [{ id: `${part.agent}:${index}`, name: part.name, detail: part.title, state, craft: agentLook(agent ?? { name: part.name, role: part.title }).craft } as const] : [];
  });
  return {
    id: `bot:${bot.project}`, name: bot.name, craft: "station", hue: nameHue(bot.projectName), state: botState(bot),
    detail: [botLine(bot) ?? "No open work", bot.chats.length && plural(bot.chats.length, "chat")].filter(Boolean).join(" · "), items,
  };
}

/** The owner in the middle, the bots round them, and all workers below. */
export function TeamSky(props: ComponentProps<typeof LiveTeam> & { readonly openBot: (project: string) => void }) {
  const { agents, tasks, loads, open, openBot } = props;
  const [view, setView] = useState<"sky" | "chart">("sky");
  const bots = useBots().toSorted((a, b) => rank(b) - rank(a));
  const shown = bots.slice(0, CARDS);
  const rest = bots.slice(CARDS);
  const job = new Map(bots.flatMap((bot) => bot.jobs.filter((row) => row.open).flatMap((row) =>
    row.parts.filter((part) => part.state === "running").map((part) => [part.agent, bot.projectName] as const))));
  const isBusy = (agent: Agent) => agent.status !== "paused" && (job.has(agent.id) || agent.status === "working" || !!loads.get(agent.id)?.active);
  const workers = agents.toSorted((a, b) => Number(isBusy(b)) - Number(isBusy(a)));
  const busy = agents.filter(isBusy).length;
  const plans = bots.flatMap((bot) => bot.jobs).filter((row) => jobState(row) === "waiting").length;
  const lineOf = (agent: Agent) => {
    if (job.has(agent.id)) return `Working for ${job.get(agent.id)}`;
    const own = tasks.find((task) => task.agentId === agent.id && task.state === "running");
    return isBusy(agent) ? own?.title ?? "Working" : agent.status === "paused" ? "Paused" : agent.role;
  };
  return (
    <>
      <div className="sky-bar">
        <div className="sky-choice" role="group" aria-label="Team view">
          <button type="button" aria-pressed={view === "sky"} onClick={() => setView("sky")}>Bots and workers</button>
          <button type="button" aria-pressed={view === "chart"} onClick={() => setView("chart")}>Chart and tasks</button>
        </div>
        <span className="sky-key" data-state="working">{plural(busy, "worker")} busy</span>
        <span className="sky-key" data-state="waiting">{plural(plans, "plan")} for you</span>
        <span className="sky-key">{agents.length - busy} free</span>
      </div>
      {view === "chart" ? <LiveTeam {...props} /> : (
        <>
          {shown.length > 0 && (
            <div className="sky-room" data-fit="">
              <SkyView systems={shown.map((bot) => toSystem(bot, agents))} label="Bots" center="You" maxRows={4} words={STATE_WORDS}
                onOpen={(id) => (id.startsWith("bot:") ? openBot(id.slice(4)) : open(id.slice(0, id.lastIndexOf(":"))))} />
            </div>
          )}
          {rest.length > 0 && (
            <section className="crew" aria-label="More bots">
              <h2>More bots</h2>
              <p>One for each project. They wait for you.</p>
              <ul>{rest.map((bot) => (
                <li key={bot.project}><button type="button" onClick={() => openBot(bot.project)}>
                  <StationArt size={40} />
                  <span><b>{bot.name}</b><small>{bot.chats.length ? plural(bot.chats.length, "chat") : "No chats yet"}</small></span>
                </button></li>
              ))}</ul>
            </section>
          )}
          <section className="crew" aria-label="Workers">
            <h2>Workers</h2>
            <p>Any bot can use any worker.</p>
            <ul>{workers.map((agent) => (
              <li key={agent.id}><button type="button" onClick={() => open(agent.id)} title={agent.role}>
                <Craft kind={agentLook(agent).craft} size={34} name={agent.name} hue={agentLook(agent).hue} state={isBusy(agent) ? "working" : "idle"} />
                <span><b>{agent.name}</b><small data-busy={isBusy(agent) || undefined}>{lineOf(agent)}</small></span>
              </button></li>
            ))}</ul>
          </section>
        </>
      )}
    </>
  );
}
