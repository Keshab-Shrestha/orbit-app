import {macDesktop} from "../../lib/macDefaults";
import {sample} from "./studioEvidence";
// Keep only fixed labels. Never retain URLs, IDs, payloads or error bodies.
const owners = {
  agents: "Agents",
  tasks: "Work",
  workflows: "Workflows",
  routines: "Schedules",
  memory: "Memory",
  brain: "Knowledge",
  projects: "Projects",
  skills: "Skills",
  plugins: "Plugins",
  apps: "Apps",
  replies: "Replies",
  dashboard: "Home",
  preferences: "Preferences",
  computer: "Computer",
  improvements: "Improvements",
  backgrounds: "Backgrounds",
  hub: "Library",
  "local-backup": "Backup",
  workspace: "Workspace",
};
function label(method: string, path: string) {
  const [, area, , action] = path.split("?")[0]!.split("/");
  const owner = area && Object.hasOwn(owners, area) ? owners[area as keyof typeof owners] : "Orbit";
  if(macDesktop){
    switch(path){
      case "/setup/scan":return "Setup · Find providers";
      case "/setup/start-ollama":return "Setup · Start Ollama";
      case "/setup/pull":return "Setup · Download Qwen";
      case "/setup/cancel":return "Setup · Cancel download";
      case "/setup/test":return "Setup · Test local model";
      case "/brain/answer/local":return "Memory · Local answer";
      case "/brain/answer/cloud":return "Memory · Cloud answer";
      case "/brain/image":return "Memory · Cloud image extraction";
    }
    const kinds:Record<string,string>={import:"Import",export:"Export",upload:"Upload",download:"Download",restore:"Restore",apply:"Apply",index:"Index",revert:"Revert",publish:"Publish",approve:"Approve",reject:"Reject"};
    const verb=path.split("?")[0]!.split("/").find(v=>Object.hasOwn(kinds,v));
    if(verb)return owner+" · "+kinds[verb];
  }
  if (area === "brain") {
    if (path === "/brain/search") return "Knowledge search";
    if (path.startsWith("/brain/rag/embed")) return "Index memories";
    if (path === "/brain/rag") return "Retrieve memories";
    if (path.endsWith("/sync")) return "Sync knowledge source";
  }
  if (area === "workflows" && action === "run") return "Queue workflow";
  if (area === "workflows" && action === "executions") return "Control workflow";
  if (area === "plugins" && action === "test")
    return method === "DELETE" ? "Stop plugin check" : "Check plugin";
  return (
    owner + " · " + (method === "DELETE" ? "Remove" : method === "POST" ? "Request" : "Update")
  );
}
type Activity = {
  id: number;
  title: string;
  at: number;
  duration?: number;
  state: "Waiting" | "Answered" | "Refused" | "Uncertain";
};
let serial = 0;
let entries: readonly Activity[] = [];
const listeners = new Set<() => void>();
export const readRequests = () => entries;
export function subscribeRequests(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function publish(next: readonly Activity[]) {
  entries = next;
  for (const fn of listeners) fn();
}
export function clearRequests() {
  publish(entries.filter((r) => r.state === "Waiting"));
  return "Past requests cleared. Active requests continue.";
}
export function describeRequests(latestOnly = false) {
  const recent = entries.slice(0, latestOnly ? 1 : 5);
  if (!recent.length) return "No recent service requests in this window.";
  return (
    recent
      .map((r) =>
        [r.title, r.state, r.duration === undefined ? "" : r.duration + " milliseconds"]
          .filter(Boolean)
          .join(". "),
      )
      .join(". ") + ". Check the owner for job completion."
  );
}
export async function trackRequest<T>(method: string, path: string, send: () => Promise<T>) {
  if (method === "GET" || method === "HEAD" || path === "/brain/rag/unembedded") return send();
  const id = ++serial;
  const start = performance.now();
  const row: Activity = { id, title: label(method, path), at: Date.now(), state: "Waiting" };
  const record=sample(row.title);publish([row, ...entries]);
  let state: Activity["state"] = "Uncertain";
  try {
    const value = await send();
    state = "Answered";
    return value;
  } catch (error) {
    if (
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      error.status >= 400 &&
      error.status < 500
    )
      state = "Refused";
    throw error;
  } finally {
    record?.(state==="Answered",Math.round(performance.now()-start));let past = 0;
    publish(
      entries
        .map((r) =>
          r.id === id ? { ...r, state, duration: Math.round(performance.now() - start) } : r,
        )
        .filter((r) => r.state === "Waiting" || ++past <= 40),
    );
  }
}
