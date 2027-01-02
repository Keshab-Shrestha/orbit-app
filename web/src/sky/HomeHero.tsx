import { ArrowUp } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import { conversationStatus } from "../components/sidebar/conversationStatus";
import { useOrbitQuery, type OrbitApi } from "../orbit/api";
import type { useInbox } from "../orbit/inbox/useInbox";
import { writeWorkspaceChoice } from "../orbit/overview/workspaceChoice";
import type { useProjects, useThreadShells } from "../state/entities";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { HomeCards, type HomeCard, type HomeItem, type HomeState } from "./HomeCards";
import "./home.css";

type Threads = ReturnType<typeof useThreadShells>;
type Projects = ReturnType<typeof useProjects>;
type Props = {
  inbox: ReturnType<typeof useInbox>;
  projects: Projects;
  threads: Threads;
  doneToday: number;
};

const RECENT = 7;
const readAgents = (api: OrbitApi) => api.agents.list();
const greeting = (hour: number) => (hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

/** One line that says how a project stands. Old failures stay out: only the last chats count for them. */
function projectLine(chats: readonly { state: HomeState; updatedAt: string }[]): string {
  const count = (state: HomeState, rows = chats) => rows.filter((chat) => chat.state === state).length;
  const waiting = count("waiting");
  const working = count("working");
  const failed = count("failed", chats.slice(0, RECENT));
  const parts = [waiting && `${waiting} ${waiting === 1 ? "needs" : "need"} you`, working && `${working} working`, failed && `${failed} failed`].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return chats[0] ? `Quiet. Last chat ${formatRelativeTimeLabel(chats[0].updatedAt)}` : "No chats yet";
}

function chatState(thread: Threads[number]): { state: HomeState; detail: string } {
  const label = resolveThreadStatusPill({ thread })?.label;
  if (label === "Pending Approval" || label === "Awaiting Input" || label === "Guest Request") return { state: "waiting", detail: "Needs you" };
  if (label === "Working" || label === "Connecting") return { state: "working", detail: "Working" };
  if (label === "Failed") return { state: "failed", detail: "Failed" };
  return { state: "idle", detail: conversationStatus("ready", thread.latestRun).word };
}

/** The first screen of Home: what needs you, a line to start work, and one card for each project. */
export function HomeHero({ inbox, projects, threads, doneToday }: Props) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const agents = useOrbitQuery(["agents"], readAgents).data;
  const pending = inbox.decisions.pending;
  const running = inbox.tasks.filter((task) => task.state === "running");
  const { systems, open } = useMemo(() => {
    const open = new Map<string, () => void>();
    // The list beside the cards already shows what needs you.
    open.set("running", () => void navigate({ to: "/orbit/agents" }));
    const work: HomeCard = {
      id: "running", name: "Running", detail: running.length + (running.length === 1 ? " task" : " tasks"), state: "idle",
      items: running.map((task): HomeItem => {
        open.set(task.id, () => void navigate({ to: "/orbit/work", search: { tab: "inbox" }, hash: task.id }));
        const agent = agents?.find((other) => other.id === task.agentId);
        return { id: task.id, name: task.title, detail: agent?.name ?? "Any agent", state: "working" };
      }),
    };
    const chats = threads.filter((thread) => !thread.archivedAt && !thread.deletedAt).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const systems = projects
      .filter((project) => !project.archivedAt && !project.isScratch)
      .map((project) => {
        const own = chats
          .filter((thread) => thread.projectId === project.id && thread.environmentId === project.environmentId)
          .map((thread) => ({ thread, updatedAt: thread.updatedAt, ...chatState(thread) }));
        open.set(project.id, () => {
          writeWorkspaceChoice(project.id);
          void navigate({ to: "/orbit/workspace" });
        });
        // A quiet chat is in the chat list. Only work that moves, waits or failed has a row here.
        const items = own
          .filter((chat, index) => chat.state === "waiting" || chat.state === "working" || (chat.state === "failed" && index < RECENT))
          .map(({ thread, state, detail }): HomeItem => {
            open.set(thread.id, () => void navigate({ to: "/$environmentId/$threadId", params: { environmentId: thread.environmentId, threadId: thread.id } }));
            return { id: thread.id, name: thread.title, detail, state };
          });
        const card: HomeCard = { id: project.id, name: project.title, detail: projectLine(own), state: "idle", items };
        return { card, busy: items.length > 0, last: own[0]?.updatedAt ?? "" };
      })
      .toSorted((a, b) => Number(b.busy) - Number(a.busy) || b.last.localeCompare(a.last))
      .map(({ card }) => card);
    return { open, systems: [...(running.length ? [work] : []), ...systems] };
  }, [agents, navigate, projects, running, threads]);
  return (
    <section className="home-hero" aria-label="Today">
      <div className="home-panel">
        <div className="home-top">
        <h2>{greeting(new Date().getHours())}</h2>
        <p className="home-count">
          <b data-state="waiting" data-some={inbox.counts.attention > 0 || undefined}>{inbox.counts.attention}</b> {inbox.counts.attention === 1 ? "needs" : "need"} you <b data-state="working" data-some={running.length > 0 || undefined}>{running.length}</b> running <b>{doneToday}</b> done today
        </p>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) void navigate({ href: "/new?prompt=" + encodeURIComponent(text.trim()) });
          }}
        >
          <input aria-label="Start a chat" placeholder="What should Orbit do next?" value={text} onChange={(event) => setText(event.target.value)} />
          <button type="submit" aria-label="Start chat" disabled={!text.trim()}><ArrowUp size={16} aria-hidden /></button>
        </form>
        <div className="home-needs">
        <h3>Needs you</h3>
        {inbox.counts.attention > 0 ? (
          <ul>
            {pending.slice(0, 3).map((row) => (
              <li key={row.id}>
                <Link to="/orbit/work" search={{ tab: "inbox" }} {...(row.task ? { hash: row.task.id } : {})}>
                  <span>{row.reason}</span>
                  <strong>{row.title}</strong>
                </Link>
              </li>
            ))}
            {pending.length > 3 && <li><Link className="home-more" to="/orbit/work" search={{ tab: "inbox" }}>{pending.length - 3} more in Inbox</Link></li>}
            {inbox.approvals > 0 && (
              <li>
                <Link to="/orbit/work" search={{ tab: "inbox" }}>
                  <span>To approve</span>
                  <strong>{inbox.approvals === 1 ? "1 suggestion in Inbox" : `${inbox.approvals} suggestions in Inbox`}</strong>
                </Link>
              </li>
            )}
          </ul>
        ) : <p className="home-clear">Nothing needs you.</p>}
        </div>
      </div>
      <HomeCards cards={systems} onOpen={(id) => open.get(id)?.()} />
    </section>
  );
}
