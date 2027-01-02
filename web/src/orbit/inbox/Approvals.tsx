import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { nameHue } from "../../sky/hues";
import { useOrbitApi } from "../api";
import { Face } from "../bots/BotFace";
import { leave } from "../bots/botMotion";
import { botApprovals, guideApprovals, type BotApproval } from "../bots/botApprovals";
import { GuideCard } from "../bots/Decisions";
import { managerRequest, shareTeam, useTeam } from "../bots/managerClient";
import { refreshBots, useBots } from "../bots/useBots";
import { ProposedAgents } from "../helpers/ProposedAgents";
import { showToast } from "../knowledge/Toast";
import type { useInbox } from "./useInbox";

/** One list of the Inbox: everything of one type that the owner approves. */
export interface ApprovalGroup {
  readonly type: string;
  readonly count: number;
  readonly content: ReactNode;
}

const MEMORIES_SHOWN = 10;
const text = (error: unknown) => (error instanceof Error ? error.message : "That did not work. Try again.");

/** Hides the card at once, and brings it back when the decision is refused. */
async function decide(button: HTMLElement, job: () => Promise<unknown>) {
  const comeBack = await leave(button.closest("li"));
  try {
    await job();
  } catch (error) {
    comeBack();
    showToast({ text: text(error), tone: "error" });
  }
}

const Row = ({ face, title, detail, children }: { readonly face?: ReactNode; readonly title: string; readonly detail: string; readonly children: ReactNode }) =>
  <li>{face}<span><b>{title}</b><small>{detail}</small></span><div>{children}</div></li>;

const Elsewhere = ({ detail, children }: { readonly detail: string; readonly children: ReactNode }) =>
  <ul><li><span><small>{detail}</small></span><div>{children}</div></li></ul>;

function BotRows({ rows, nameOf }: { readonly rows: ReadonlyArray<BotApproval>; readonly nameOf: (id: string) => string }) {
  const send = (button: HTMLElement, row: BotApproval, choice: "yes" | "no") =>
    void decide(button, async () => {
      shareTeam(await managerRequest(row[choice].send));
      refreshBots();
    });
  return (
    <ul>{rows.map((row) => (
      <Row key={row.id} face={<Face kind="bot" hue={nameHue(nameOf(row.manager))} size={34} mood="awake" />} title={row.title} detail={row.detail}>
        <Button size="orbit" variant="ghost" onClick={(event) => send(event.currentTarget, row, "no")}>{row.no.label}</Button>
        <Button size="orbit" variant="subtle" onClick={(event) => send(event.currentTarget, row, "yes")}>{row.yes.label}</Button>
      </Row>
    ))}</ul>
  );
}

/** Every approval that is not a plan, a question or a task, in the order of the Inbox. `replies` shows the drafts. */
export function useApprovalGroups(inbox: ReturnType<typeof useInbox>, replies: ReactNode): ReadonlyArray<ApprovalGroup> {
  const api = useOrbitApi();
  const team = useTeam();
  const bots = useBots();
  const asks = botApprovals(team, bots);
  const guide = guideApprovals(bots);
  const nameOf = (id: string) => team.managers.find((manager) => manager.id === id)?.name ?? "";
  const ofBots = (type: BotApproval["type"]) => asks.filter((row) => row.type === type);
  const { skills, telegram, improvements } = inbox.counts;
  const { memories, agentProposals, proposals } = inbox;
  const decideMemory = (button: HTMLElement, id: string, isKept: boolean) =>
    void decide(button, async () => {
      await (isKept ? api.memory.suggestions.accept(id) : api.memory.suggestions.deny(id));
      inbox.reload();
      showToast({ text: isKept ? "Kept in memory." : "Not kept. Orbit will not ask again.", undo: () => void api.memory.suggestions.undo(id).then(inbox.reload).catch((error) => showToast({ text: text(error), tone: "error" })) });
    });
  const decideAgent = (job: Promise<unknown>) => job.then(inbox.reload, (error) => showToast({ text: text(error), tone: "error" }));
  const botGroup = (type: BotApproval["type"]): ApprovalGroup => ({ type, count: ofBots(type).length, content: <BotRows rows={ofBots(type)} nameOf={nameOf} /> });
  return [
    { type: "Skills", count: ofBots("Skills").length + skills, content: <>
      <BotRows rows={ofBots("Skills")} nameOf={nameOf} />
      {skills > 0 && <Elsewhere detail={`${skills === 1 ? "1 community skill waits" : `${skills} community skills wait`}. Read a skill before you approve it.`}>
        <Button size="orbit" variant="outline" render={<Link to="/orbit/library" search={{ tab: "skills", skillView: "pending" }} />}>Review skills</Button>
      </Elsewhere>}
    </> },
    botGroup("Lessons"),
    botGroup("Preferences"),
    { type: "Project guides", count: guide.length, content: <ul>{guide.map(({ bot, line }) => <GuideCard key={`${bot.project}:${line.id}`} bot={bot} line={line} />)}</ul> },
    { type: "Memories", count: memories.length, content: <ul>
      {memories.slice(0, MEMORIES_SHOWN).map((row) => (
        <Row key={row.id} title={row.text} detail={row.source ? `From ${row.source}` : "Suggested by an agent"}>
          <Button size="orbit" variant="ghost" onClick={(event) => decideMemory(event.currentTarget, row.id, false)}>Skip</Button>
          <Button size="orbit" variant="subtle" onClick={(event) => decideMemory(event.currentTarget, row.id, true)}>Keep</Button>
        </Row>
      ))}
      {memories.length > MEMORIES_SHOWN && <Row title={`${memories.length - MEMORIES_SHOWN} more`} detail="They show here when you decide these, or see them all in Memory.">
        <Button size="orbit" variant="outline" render={<Link to="/orbit/memory" search={{ tab: "facts" }} />}>Open Memory</Button>
      </Row>}
    </ul> },
    botGroup("New leads"),
    { type: "New agents", count: agentProposals.length, content: <ProposedAgents proposals={agentProposals}
      onApprove={(proposal) => decideAgent(api.agentProposals.approve(proposal.id))} onReject={(proposal) => decideAgent(api.agentProposals.reject(proposal.id))} /> },
    { type: "Reply drafts", count: inbox.replies.length, content: replies },
    { type: "Artifacts", count: proposals.length, content: <Elsewhere detail={proposals.map((row) => row.appName || row.name || "Artifact change").join(", ")}>
      <Button size="orbit" variant="outline" render={<Link to="/orbit/library" search={{ tab: "artifacts" }} />}>Review artifacts</Button>
    </Elsewhere> },
    { type: "Telegram chats", count: telegram, content: <Elsewhere detail="A chat can talk to Orbit only after you allow it.">
      <Button size="orbit" variant="outline" render={<Link to="/settings/connections" search={{ tab: "channels" }} />}>Review chats</Button>
    </Elsewhere> },
    { type: "Improvements", count: improvements, content: <Elsewhere detail="Changes to agents and skills that Orbit suggests from finished work.">
      <Button size="orbit" variant="outline" render={<Link to="/orbit/work" search={{ tab: "inbox" }} hash="improvement-review" />}>Review improvements</Button>
    </Elsewhere> },
  ].filter((group) => group.count > 0);
}
