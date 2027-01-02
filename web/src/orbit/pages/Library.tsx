import { FileText, ImageIcon, PanelsTopLeft, Plus, Search, X } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useCallback, useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { pluginService } from "@orbit/shared/pluginServices";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { macDesktop } from "../../lib/macDefaults";
import { useOrbitQuery, type OrbitApi, type OrbitApp, type OrbitAppPage, type Plugin, type Skill, type HubSkill, useOrbitApi } from "../api";
import { ArtifactPanel } from "../apps/ArtifactPanel";
import { Modal } from "../helpers/Modal";
import { PluginIcon } from "../knowledge/PluginIcon";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { RailGroup, RailPane, RailRow } from "../nav/RailPane";
import { orbitPageMeta } from "../orbitPages";
import { openActivity } from "../overview/activity";
import { ReportManager } from "../overview/TaskWidget";
import { AppsPage } from "./Apps";
import { LibrarySearch } from "./LibrarySearch";
import { PluginsPage } from "./Plugins";
import { SkillsPage, type SkillView } from "./Skills";
import type { LibraryTab } from "../pageTabs";
import { EmptyState, LoadState, OrbitPage } from "../ui";
import { useVoiceActions } from "../voice/voiceActions";
import { groupByTopic } from "../../sky/libraryTopics";
import { Craft } from "../../sky/Craft";
import { craftKind } from "../../sky/craftKind";
import { nameHue } from "../../sky/hues";
import { InSheet } from "../../sky/SheetPage";
import "../../sky/library.css";

type Kind = "all" | LibraryTab;
type Sheet = { readonly title: string } & (
  | { readonly page: "skills"; readonly view: SkillView; readonly id?: string }
  | { readonly page: "plugins"; readonly view: "discover" | "installed"; readonly id?: string }
  | { readonly page: "artifacts"; readonly id?: string }
  | { readonly page: "collections" }
);
type State = "review" | "on" | "off" | "bad" | "plain" | "own";

const meta = orbitPageMeta("library");
const ARTIFACT_ICON = { html: PanelsTopLeft, markdown: FileText, svg: ImageIcon };
// Services with their own icon. The shelf shows them until the first plugin is there.
const POPULAR = ["notion", "figma", "github", "linear", "slack", "gmail", "sentry", "stripe"];
const HABIT = "Build a weekly habit tracker artifact with a daily checklist and a progress chart.";

const VIEW_TITLE: Record<SkillView, string> = { installed: "Community skills", pending: "Skills to review", browse: "Community skills", mine: "My skills", shared: "Shared skills" };

const settled = <T,>(result: PromiseSettledResult<T>, empty: T) => (result.status === "fulfilled" ? result.value : empty);

async function readShelf(api: OrbitApi) {
  const all = await Promise.allSettled([api.skills.list(), api.plugins.list(), api.apps.list(), api.apps.proposals.list()]);
  const [skills, plugins, apps, proposals] = all;
  return {
    skills: settled(skills, []).filter((skill) => !skill.archived),
    plugins: settled(plugins, []),
    apps: settled(apps, []),
    proposals: settled(proposals, []),
    missing: ["Skills", "Plugins", "Artifacts", "Artifact reviews"].filter((_, index) => all[index]!.status === "rejected"),
  };
}
// The community list can come from the network, so the shelf does not wait for it.
const readHub = (api: OrbitApi) => api.hub.search("").catch((): ReadonlyArray<HubSkill> => []);

function skillSheet(skill: Skill): Sheet {
  const view = skill.id.startsWith("user:") && macDesktop ? "shared" : skill.source === "hub" ? "installed" : "mine";
  return { page: "skills", view, id: skill.id, title: skill.name };
}
function skillState(skill: Skill, hub: ReadonlyArray<HubSkill>): [State, string] {
  if (hub.some((item) => item.updateAvailable && "own:hub-" + item.id === skill.id)) return ["review", "Update"];
  const agents = new Set([...skill.agentIds, ...(skill.automaticAgentIds ?? [])]).size;
  if (agents) return ["on", agents + (agents === 1 ? " agent" : " agents")];
  return skill.id.startsWith("user:") ? ["plain", "Shared"] : ["own", skill.source === "hub" ? "Community" : skill.readOnly ? "Project" : "Mine"];
}
function pluginState(plugin: Plugin): [State, string] {
  if (!plugin.enabled) return ["off", "Off"];
  if (plugin.kind === "skill-pack") return ["on", "Skill pack"];
  if (plugin.status === "failed") return ["bad", "Failed"];
  if (macDesktop && !plugin.trusted) return ["review", "Not trusted"];
  return plugin.status === "ready" ? ["on", "Ready"] : ["review", "Not tested"];
}
function pluginLine(plugin: Plugin) {
  if (plugin.tools.length) return plugin.tools.length + " tools: " + plugin.tools.slice(0, 3).join(", ");
  return URL.canParse(plugin.source) ? new URL(plugin.source).host : plugin.source;
}

function Tile({ name, line, state, icon, onOpen }: {
  readonly name: string;
  readonly line: string;
  readonly state: readonly [State, string];
  readonly icon?: ReactNode;
  readonly onOpen: () => void;
}) {
  return (
    <li>
      <button type="button" className="shelf-tile" data-state={state[0]} title={line} onClick={onOpen}>
        {icon ?? <Craft kind={craftKind(name + " " + line)} size={40} hue={nameHue(name)} state={state[0] === "on" ? "working" : "idle"} />}
        <span className="shelf-name">{name}</span>
        <span className="shelf-state">{state[1]}</span>
        <span className="shelf-line">{line || "No description"}</span>
      </button>
    </li>
  );
}

function Shelf({ id, title, count, links, children }: {
  readonly id: string;
  readonly title: string;
  readonly count?: number;
  readonly links?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section id={id} className="shelf" aria-labelledby={id + "-title"}>
      <header>
        <h2 id={id + "-title"}>{title}</h2>
        {count !== undefined && <small>{count}</small>}
        {links && <div className="shelf-links">{links}</div>}
      </header>
      {children}
    </section>
  );
}

const topicId = (topic: string) => "shelf-" + topic.toLowerCase().replaceAll(" ", "-");
const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start" });

/** Skills, plugins and artifacts on one shelf. A tile opens the page of that item in a side sheet. */
export function LibraryPage({ tab = "skills", skillView, item, onTab = () => {} }: {
  readonly tab?: LibraryTab;
  readonly skillView?: SkillView | undefined;
  readonly item?: string | undefined;
  readonly onTab?: (tab: LibraryTab, id?: string) => void;
}) {
  const api = useOrbitApi();
  const shelf = useOrbitQuery(["skills", "plugins", "apps"], readShelf);
  const hub = useOrbitQuery(["hub"], readHub).data ?? [];
  const { toast, show } = useToast();
  const { run } = useRun(useCallback((text: string) => show({ text, tone: "error" }), [show]));
  const [term, setTerm] = useState("");
  const needle = useDeferredValue(term.trim().toLowerCase());
  // The address names the first section when nobody chose one, so a visit starts with everything.
  const [kind, setKind] = useState<Kind>(tab === "skills" ? "all" : tab);
  const [picked, setSheet] = useState<Sheet | null>(null);
  const [page, setPage] = useState<OrbitAppPage | null>(null);
  const [seenTab, setSeenTab] = useState(tab);
  if (seenTab !== tab) {
    setSeenTab(tab);
    if (kind !== "all" || tab !== "skills") setKind(tab);
  }

  const data = shelf.data;
  const pending = hub.filter((skill) => skill.pending && !skill.installed);
  const reviews = pending.length + (data?.proposals.length ?? 0);
  const has = (...texts: string[]) => needle.split(/\s+/).every((word) => texts.join(" ").toLowerCase().includes(word));
  const skills = (data?.skills ?? []).filter((skill) => has(skill.name, skill.description, skill.id));
  const plugins = (data?.plugins ?? []).filter((plugin) => has(plugin.name, plugin.source, ...plugin.tools));
  const apps = (data?.apps ?? []).filter((app) => has(app.name, app.description));
  const topics = useMemo(() => groupByTopic(skills), [skills]);
  const shown = (name: LibraryTab) => kind === "all" || kind === name;
  const found = (shown("skills") ? skills.length : 0) + (shown("plugins") ? plugins.length : 0) + (shown("artifacts") ? apps.length : 0);

  const openApp = (app: OrbitApp) => void run("open:" + app.id, async () => setPage(await api.apps.page(app.id)));
  const sheetFor = (name: LibraryTab, id: string): Sheet | null => {
    const skill = name === "skills" && data?.skills.find((entry) => entry.id === id);
    if (skill) return skillSheet(skill);
    const entry = (name === "plugins" ? data?.plugins : data?.apps)?.find((row) => row.id === id);
    if (!entry) return null;
    return name === "plugins" ? { page: "plugins", view: "installed", id, title: entry.name } : { page: "artifacts", id, title: entry.name };
  };
  // A link to one item, or to one skill view, opens its sheet until the reader closes it.
  const linked = item ? sheetFor(tab, item) : skillView ? { page: "skills" as const, view: skillView, title: VIEW_TITLE[skillView] } : null;
  const sheet = picked ?? linked;
  const close = () => {
    setSheet(null);
    if (item || skillView) onTab(tab);
  };
  const choose = (next: Kind) => {
    setKind(next);
    onTab(next === "all" ? "skills" : next);
  };
  // The rail lists the full shelf, so a jump first brings back a section that a chip hides.
  const go = (id: string) => {
    if (kind !== "all") choose("all");
    requestAnimationFrame(() => jump(id));
  };
  const discover = () => setSheet({ page: "plugins", view: "discover", title: "Discover plugins" });
  const installed = () => setSheet({ page: "plugins", view: "installed", title: "Installed plugins" });
  const mine = () => setSheet({ page: "skills", view: "mine", title: "My skills" });
  const browse = () => setSheet({ page: "skills", view: "browse", title: "Community skills" });
  const shared = () => setSheet({ page: "skills", view: "shared", title: "Shared skills" });
  const review = () => setSheet(pending.length ? { page: "skills", view: "pending", title: "Skills to review" } : { page: "artifacts", title: "Artifacts" });
  const say = (phrases: string[], action: () => void, reply: string) => ({ phrases, run: () => { action(); return reply; } });
  useVoiceActions(sheet || page ? [] : [
    say(["open skills", "show skills"], () => choose("skills"), "Skills"),
    say(["open plugins", "show plugins"], () => choose("plugins"), "Plugins"),
    say(["open artifacts", "show artifacts"], () => choose("artifacts"), "Artifacts"),
    say(["browse skills", "open skill sources"], browse, "Community skills."),
    say(["open shared skills", "show shared skills"], shared, "Shared skills."),
    say(["discover integrations", "discover plugins"], discover, "Discover integrations."),
    say(["installed plugins", "show installed plugins"], installed, "Installed servers."),
    say(["clear library search"], () => setTerm(""), "Cleared"),
    ...["search library", "search skills"].map((prefix) => ({
      phrases: [prefix], prefix, run: (value: string) => { setTerm(value); return "Searching for " + value; },
    })),
    ...(data?.apps ?? []).map((app) => say(["open artifact " + app.name, "preview " + app.name], () => openApp(app), app.name)),
  ]);

  const chips: ReadonlyArray<readonly [Kind, string, number | undefined]> = [
    ["all", "Everything", undefined],
    ["skills", "Skills", data?.skills.length],
    ["plugins", "Plugins", data?.plugins.length],
    ["artifacts", "Artifacts", data?.apps.length],
  ];
  const toolbar = (
    <>
      <ReportManager />
      <Menu>
        <MenuTrigger render={<Button size="orbit" />}><Plus aria-hidden />Add</MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={mine}>Write a skill</MenuItem>
          <MenuItem onClick={browse}>Get a community skill</MenuItem>
          <MenuItem onClick={discover}>Connect a plugin</MenuItem>
          <MenuItem onClick={installed}>Add a server or paste JSON</MenuItem>
        </MenuPopup>
      </Menu>
    </>
  );
  return (
    <OrbitPage title={meta.label} description="Everything your agents can use." pageId={meta.id} toolbar={toolbar} list>
      {data && (
        <RailPane fallback={null}>
          <RailGroup label="On this shelf">
            <RailRow detail={plugins.length} onClick={() => go("shelf-plugins")}>Plugins</RailRow>
            <RailRow detail={apps.length} onClick={() => go("shelf-artifacts")}>Artifacts</RailRow>
          </RailGroup>
          <RailGroup label="Skills">
            {topics.map(({ topic, items }) => <RailRow key={topic} detail={items.length} onClick={() => go(topicId(topic))}>{topic}</RailRow>)}
          </RailGroup>
        </RailPane>
      )}
      <div className="shelf-top">
        <label className="shelf-search">
          <Search aria-hidden />
          <input type="search" aria-label="Search library" placeholder="What do you need?" value={term} onChange={(event) => setTerm(event.target.value)} />
          {term && <button type="button" aria-label="Clear search" onClick={() => setTerm("")}><X aria-hidden size={18} /></button>}
        </label>
        <div className="sky-bar">
          <div className="sky-choice" role="group" aria-label="Library sections">
            {chips.map(([id, label, count]) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => choose(id)}>{label}{count !== undefined && <small>{count}</small>}</button>
            ))}
          </div>
          <button type="button" className="shelf-review" data-some={reviews > 0 || undefined} onClick={review}>
            <b>{reviews}</b> to review
          </button>
          <button type="button" className="shelf-quiet" onClick={() => setSheet({ page: "collections", title: "Stars, collections and usage" })}>Stars and collections</button>
          <span className="sr-only" role="status">{needle ? found + " matches" : ""}</span>
        </div>
      </div>
      {shelf.status === "loading" && <LoadState>Loading the library…</LoadState>}
      {data && data.missing.length > 0 && (
        <p role="alert" className="shelf-note">{data.missing.join(", ")} did not load. <button type="button" onClick={shelf.reload}>Try again</button></p>
      )}
      {data && needle && found === 0 && <EmptyState title="Nothing matches" description={`Nothing on this shelf matches "${term.trim()}".`} action={<Button size="orbit" variant="outline" onClick={browse}>Look in community skills</Button>} />}
      {data && reviews > 0 && !needle && kind === "all" && (
        <Shelf id="shelf-review" title="To review" count={reviews}>
          <ul className="shelf-grid">
            {pending.map((skill) => <Tile key={skill.id} name={skill.name} line={skill.description} state={["review", "Skill"]} onOpen={() => setSheet({ page: "skills", view: "pending", id: skill.id, title: skill.name })} />)}
            {data.proposals.map((proposal) => <Tile key={proposal.id} name={proposal.name ?? proposal.appName ?? "Artifact"} line={proposal.description ?? "An agent wants to " + proposal.action + " this artifact."} state={["review", "Artifact"]} onOpen={() => setSheet({ page: "artifacts", title: "Artifacts" })} />)}
          </ul>
        </Shelf>
      )}
      {data && (shown("plugins") || shown("artifacts")) && (!needle || plugins.length > 0 || apps.length > 0) && (
        <div className="shelf-pair">
          {shown("plugins") && (!needle || plugins.length > 0) && (
            <Shelf id="shelf-plugins" title="Plugins" count={plugins.length} links={<>
              <button type="button" onClick={discover}>Discover</button>
              <button type="button" onClick={installed}>Installed</button>
              <button type="button" onClick={() => openActivity("plugin-activity")}>Plugin calls</button>
            </>}>
              {plugins.length ? (
                <ul className="shelf-grid">
                  {plugins.map((plugin) => (
                    <Tile key={plugin.id} name={plugin.name} line={pluginLine(plugin)} state={pluginState(plugin)}
                      icon={<PluginIcon size="large" service={plugin.kind === "mcp" ? pluginService(plugin.source) : "skill-pack"} />}
                      onOpen={() => setSheet(sheetFor("plugins", plugin.id))} />
                  ))}
                </ul>
              ) : (
                <button type="button" className="shelf-door" onClick={discover}>
                  <span className="shelf-icons">{POPULAR.map((service) => <PluginIcon key={service} size="large" service={service} />)}</span>
                  <strong>Connect your first plugin</strong>
                  <span>Give your agents a way into the apps you use.</span>
                </button>
              )}
            </Shelf>
          )}
          {shown("artifacts") && (!needle || apps.length > 0) && (
            <Shelf id="shelf-artifacts" title="Artifacts" count={apps.length}>
              {apps.length ? (
                <ul className="shelf-grid">
                  {apps.map((app) => {
                    const Icon = ARTIFACT_ICON[app.kind];
                    return <Tile key={app.id} name={app.name} line={app.description} state={["own", "v" + app.version]} icon={<span aria-hidden className="shelf-paper" style={{ "--hue": nameHue(app.name) } as React.CSSProperties}><Icon /></span>} onOpen={() => openApp(app)} />;
                  })}
                </ul>
              ) : (
                <Link className="shelf-door" to="/new" search={{ prompt: HABIT }}>
                  <span className="shelf-icons">{[164, 262, 34].map((hue, index) => {
                    const Icon = [PanelsTopLeft, FileText, ImageIcon][index]!;
                    return <span key={hue} aria-hidden className="shelf-paper" style={{ "--hue": hue } as React.CSSProperties}><Icon /></span>;
                  })}</span>
                  <strong>Draft a habit tracker</strong>
                  <span>Agents build small pages for you. You review the prompt first.</span>
                </Link>
              )}
            </Shelf>
          )}
        </div>
      )}
      {data && shown("skills") && !needle && skills.length === 0 && <EmptyState title="No skills yet" description="A skill teaches your agents one way to work." action={<Button size="orbit" variant="outline" onClick={browse}>Get a community skill</Button>} />}
      {data && shown("skills") && skills.length > 0 && (
        <>
          <header className="shelf-head">
            <h2>Skills</h2><small>{skills.length}</small>
            <div className="shelf-links">
              <button type="button" onClick={mine}>My skills</button>
              {macDesktop && <button type="button" onClick={shared}>Shared folder</button>}
              <button type="button" onClick={browse}>Community</button>
            </div>
          </header>
          {topics.map(({ topic, items }) => (
            <Shelf key={topic} id={topicId(topic)} title={topic} count={items.length}>
              <ul className="shelf-grid">
                {items.map((skill) => <Tile key={skill.id} name={skill.name} line={skill.description} state={skillState(skill, hub)} onOpen={() => setSheet(skillSheet(skill))} />)}
              </ul>
            </Shelf>
          ))}
        </>
      )}
      {sheet && (
        <Modal title={sheet.title} variant="drawer" wide={!("id" in sheet)} onClose={close}>
          <InSheet value={"id" in sheet ? "item" : "page"}>
            {sheet.page === "skills" ? <SkillsPage key={(sheet.id ?? "") + sheet.view} match={sheet.id} initialView={sheet.view} />
              : sheet.page === "plugins" ? <PluginsPage key={(sheet.id ?? "") + sheet.view} match={sheet.id} initialView={sheet.view} />
                : sheet.page === "artifacts" ? <AppsPage match={sheet.id} />
                  : <LibrarySearch expanded={macDesktop} pick={(name, id) => setSheet(sheetFor(name, id))} />}
          </InSheet>
        </Modal>
      )}
      {page && <ArtifactPanel key={page.id} app={page} api={api} onClose={() => { setPage(null); if (item) onTab(tab); }} onChanged={shelf.reload} onRemoved={(removed) => { setPage(null); show({ text: `${removed.name} was removed.` }); }} />}
      {toast}
    </OrbitPage>
  );
}
