import { ArrowUp } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { resolveThreadStatusPill } from "../components/Sidebar.logic";
import { conversationStatus } from "../components/sidebar/conversationStatus";
import { useCheckoutWaits, type CheckoutWaits } from "../lib/checkoutWaits";
import { useOrbitQuery, type OrbitApi } from "../orbit/api";
import type { useInbox } from "../orbit/inbox/useInbox";
import { writeWorkspaceChoice } from "../orbit/overview/workspaceChoice";
import type { useProjects, useThreadShells } from "../state/entities";
import { SkyView } from "./SkyView";
import { nameHue } from "./hues";
import type { SkyItem, SkyState, SkySystem } from "./skyLayout";
import { agentLooks } from "./teams";

type Threads = ReturnType<typeof useThreadShells>;
type Projects = ReturnType<typeof useProjects>;
type Props = {
  inbox: ReturnType<typeof useInbox>;
  projects: Projects;
  threads: Threads;
  doneToday: number;
};

const readAgents = (api: OrbitApi) => api.agents.list();
const greeting = (hour: number) => (hour < 5 ? "Good night" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

function chatState(thread: Threads[number], waits: CheckoutWaits): { state: SkyState; detail: string } {
  const label = resolveThreadStatusPill({ thread })?.label;
  if (label === "Pending Approval" || label === "Awaiting Input" || label === "Guest Request") return { state: "waiting", detail: "Needs you" };
  if (waits.has(thread.id)) return { state: "idle", detail: "Waiting" };
  if (label === "Working" || label === "Connecting") return { state: "working", detail: "Working" };
  if (label === "Failed") return { state: "failed", detail: "Failed" };
  return { state: "idle", detail: conversationStatus("ready", thread.latestRun, false).word };
}

/** The first screen of Home: what needs you, a line to start work, and one card for each project around the planet. */
export function HomeHero({ inbox, projects, threads, doneToday }: Props) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const agents = useOrbitQuery(["agents"], readAgents).data;
  const waits = useCheckoutWaits(threads.some((thread) => thread.runtime?.status === "starting"));
  const pending = inbox.decisions.pending;
  const running = inbox.tasks.filter((task) => task.state === "running");
  const { systems, open } = useMemo(() => {
    const open = new Map<string, () => void>();
    const looks = agentLooks(agents ?? []);
    // The list beside the planet already shows what needs you.
    open.set("running", () => void navigate({ to: "/orbit/agents" }));
    const work: SkySystem = {
      id: "running", name: "Running", detail: running.length + (running.length === 1 ? " task" : " tasks"), state: "idle", hue: 158,
      items: running.map((task): SkyItem => {
        open.set(task.id, () => void navigate({ to: "/orbit/work", search: { tab: "inbox" }, hash: task.id }));
        const agent = agents?.find((other) => other.id === task.agentId);
        return { id: task.id, name: task.title, detail: agent?.name ?? "Any agent", state: "working", craft: "rocket", ...(agent && looks.get(agent.id)) };
      }),
    };
    const chats = threads.filter((thread) => !thread.archivedAt && !thread.deletedAt).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const systems = projects.filter((project) => !project.archivedAt).slice(0, 7).map((project): SkySystem => {
      const own = chats.filter((thread) => thread.projectId === project.id && thread.environmentId === project.environmentId).slice(0, 7);
      open.set(project.id, () => {
        writeWorkspaceChoice(project.id);
        void navigate({ to: "/orbit/workspace" });
      });
      const items = own.map((thread): SkyItem => {
        open.set(thread.id, () => void navigate({ to: "/$environmentId/$threadId", params: { environmentId: thread.environmentId, threadId: thread.id } }));
        return { id: thread.id, name: thread.title, ...chatState(thread, waits) };
      });
      return { id: project.id, name: project.title, detail: own.length ? own.length + (own.length === 1 ? " recent chat" : " recent chats") : "No chats yet", hue: nameHue(project.title), state: "idle", craft: "base", items };
    });
    return { open, systems: [...(running.length ? [work] : []), ...systems] };
  }, [agents, navigate, projects, running, threads, waits]);
  return (
    <section className="home-hero" aria-label="Today">
      <div className="home-panel">
        <h2>{greeting(new Date().getHours())}</h2>
        <p className="home-count">
          <b data-state="waiting">{pending.length}</b> need you <b data-state="working">{running.length}</b> running <b>{doneToday}</b> done today
        </p>
        {pending.length > 0 ? (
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
          </ul>
        ) : <p className="home-clear">Nothing needs you. The sky is clear.</p>}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) void navigate({ href: "/new?prompt=" + encodeURIComponent(text.trim()) });
          }}
        >
          <input aria-label="Start a chat" placeholder="What should Orbit do next?" value={text} onChange={(event) => setText(event.target.value)} />
          <button type="submit" aria-label="Start chat" disabled={!text.trim()}><ArrowUp size={16} aria-hidden /></button>
        </form>
      </div>
      <SkyView systems={systems} label="Today's work" center="Orbit" maxRows={2} onOpen={(id) => open.get(id)?.()} />
    </section>
  );
}
