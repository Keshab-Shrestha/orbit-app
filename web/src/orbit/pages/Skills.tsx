import { LibraryItems, useLibraryRail } from "../nav/LibraryItems";
import { Lessons } from "../knowledge/Lessons";
import { macDesktop } from "../../lib/macDefaults";
import { useVoiceActions } from "../voice/voiceActions";
import type { ReactNode } from "react";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SkillUsage } from "../knowledge/SkillUsage";
import { runsBySkill } from "../knowledge/skillUsageModel";
import { Search } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import { useOrbitApi, useOrbitQuery, type HubSkill } from "../api";
import { orbitPageMeta } from "../orbitPages";
import { Button } from "../../components/ui/button";
import { Tabs, type TabItem } from "../../components/ui/tabs";
import { TextInput } from "../knowledge/controls";
import { HubCard } from "../knowledge/HubCard";
import { HubSource } from "../knowledge/HubSource";
import { atLimit, splitHub } from "../knowledge/hubModel";
import { SharedSkills } from "../knowledge/SharedSkills";
import { SkillEditor } from "../knowledge/SkillEditor";
import { HubRevision } from "../knowledge/HubRevision";
import { SkillPreview } from "../knowledge/SkillPreview";
import { useToast } from "../knowledge/Toast";
import { useRun } from "../knowledge/useRun";
import { OrbitPage, EmptyState, StatusDot, LoadState } from "../ui";

const meta = orbitPageMeta("library");
const DESCRIPTION =
  "Your skills and community skills to install.";
export type SkillView = "installed" | "pending" | "browse" | "mine" | "shared";

export function SkillsPage({ tabs: pageTabs,match, initialView = "installed" }: {match?:string|undefined;
  readonly tabs?: ReactNode;
  readonly initialView?: SkillView;
} = {}) {
  const rail=useLibraryRail();
  const [hubSelection,selectHub]=useState<string|null>(null);
  const api = useOrbitApi();
  const environmentId = usePrimaryEnvironmentId();
  const runs = useEnvironmentQuery(environmentId === null ? null : serverEnvironment.taskRuns({ environmentId, input: {} }));
  const usage = useMemo(() => runsBySkill(runs.data?.runs ?? []), [runs.data]);
  const historyUnavailable = runs.data === null;
  const [choice, setTab] = useState<SkillView | null>(null);
  const [search, setSearch] = useState("");
  useVoiceActions(macDesktop ? [{
    phrases: ["open shared skills", "show shared skills"],
    run: () => {
      setTab("shared");
      return "Shared skills. Say search shared skills followed by a name.";
    },
  }] : []);
  useVoiceActions(macDesktop?[{phrases:["browse skills","open skill sources"],run:()=>{setTab("browse");return "Browse skills. Say review Superpowers or search skills.";}}]:[]);
  useVoiceActions([{
    phrases: ["search skills"], prefix: "search skills", run: value => {
      setSearch(value);
      return value ? "Searching skills for " + value : "Showing all skills";
    },
  }]);
  const [review,setReview]=useState<{skill:HubSkill;restore:boolean}|null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const { toast, show } = useToast();
  const { busy, run } = useRun(useCallback((text: string) => show({ text, tone: "error" }), [show]));

  const [reload, setReload] = useState(0);

  const readHub = useCallback((client: typeof api, text: string) =>
    client.hub.search(text).then(
      (items) => ({ items, error: null }),
      (cause: unknown) => ({ items: [] as ReadonlyArray<HubSkill>, error: cause instanceof Error ? cause.message : String(cause) }),
    ), []);
  const load = useCallback(
    (client: typeof api) => {
      void reload;
      return Promise.all([
        readHub(client, ""),
        client.hub.limits().catch(() => ({ installed: 0, max: 30 })),
        client.skills.list(),
        client.hub.status(),
        client.skills.status(),
      ]);
    },
    [reload, readHub],
  );
  const query = useOrbitQuery(["hub", "skills"], load);
  const loadSearch = useCallback((client: typeof api) =>
    search.trim() ? readHub(client, search) : Promise.resolve(null), [readHub, search]);
  const searchQuery = useOrbitQuery(["hub"], loadSearch);

  useVoiceActions(macDesktop && query.status==="ready"?["review skill update","review skill rollback","review community skill"].map(prefix=>({
    phrases:[prefix],prefix,run:(value:string)=>{
      const matches=query.data[0].items.filter(item=>item.name.toLowerCase()===value.trim().toLowerCase()||item.id===value.trim());
      const skill=matches[0];
      if(matches.length!==1||!skill)return "Choose one community skill by its exact name.";
      if(prefix==="review community skill")setPreviewId(skill.id);
      else if(skill.installed)setReview({skill,restore:prefix.endsWith("rollback")});
      else return "Install the skill first.";
      return "Review "+skill.name+".";
    }
  })):[]);
  if (query.status !== "ready") {
    return (
      <OrbitPage title={meta.label} description={DESCRIPTION} pageId={meta.id} tabs={pageTabs}>
        {query.status === "loading" ? (
          <LoadState>Loading skills…</LoadState>
        ) : (
          <EmptyState
            title="Skills did not load"
            description={query.error.message}
            action={
              <Button size="orbit" variant="outline" onClick={query.reload}>
                Try again
              </Button>
            }
          />
        )}
      </OrbitPage>
    );
  }

  const [allRead, limits, skills, hubStatus, skillsStatus] = query.data;
  const foundRead = search.trim() ? searchQuery.data : allRead;
  const all = allRead.items;
  const found = foundRead?.items ?? [];
  const source = hubStatus.source ?? null;
  const hubOpen = hubStatus.available;
  const groups = splitHub(all);
  const full = atLimit(limits.installed, limits.max);
  const previewed = all.find((skill) => skill.id === previewId) ?? null;
  const local = macDesktop ? skills.filter((s) => !s.id.startsWith("user:")) : skills;
  const sharedTabs: TabItem<SkillView>[] = macDesktop
    ? [{ id: "shared", label: "Shared", count: skills.length - local.length }]
    : [];
  const mine: TabItem<SkillView> = { id: "mine", label: "My skills", count: local.filter((skill) => skill.source === "own").length };
  // The hub cannot keep skills (no data folder): one tab says so, and the page opens on My skills.
  const tabs: ReadonlyArray<TabItem<SkillView>> = hubOpen
    ? [
        { id: "installed", label: macDesktop ? "Community installed" : "Installed", count: groups.installed.length },
        { id: "pending", label: "Pending", count: groups.pending.length },
        { id: "browse", label: "Browse" },
        mine,
        ...sharedTabs,
      ]
    : [mine, ...sharedTabs, { id: "browse", label: "Community" }];
  const hubMatch=macDesktop&&match&&skills.some(s=>s.id===match&&s.source==="hub")?match:null;
  const tab = choice ?? (hubMatch&&hubOpen?"installed":macDesktop && match?.startsWith("user:") ? "shared" : macDesktop && initialView === "installed" && !groups.installed.length && (mine.count || sharedTabs[0]?.count)
    ? (mine.count ? "mine" : "shared")
    : initialView);
  const shown: SkillView = tabs.some((item) => item.id === tab) ? tab : tabs[0]?.id ?? "mine";

  const installed=hubMatch?groups.installed.filter(skill=>"own:hub-"+skill.id===hubMatch||skill.id===hubMatch):groups.installed;
  const community=shown==="installed"?installed:shown==="pending"?groups.pending:shown==="browse"&&hubOpen&&source!==null?found:null;
  const active=community?.find(skill=>skill.id===hubSelection)??community?.[0];

  const approve = (skill: HubSkill) =>
    run(`approve:${skill.id}`, async () => {
      await api.hub.install(skill.id);
      setPreviewId(null);
      show({ text: `${skill.name} is installed.` });
    });
  const reject = (skill: HubSkill) =>
    run(`reject:${skill.id}`, async () => {
      await api.hub.reject(skill.id);
      setPreviewId(null);
      show({ text: `${skill.name} was rejected.` });
    });
  const update = (skill: HubSkill) =>
    run(`update:${skill.id}`, async () => {
      const next = await api.hub.update(skill.id);
      show({ text: `${skill.name} is now v${next.version}.` });
    });
  const uninstall = (skill: HubSkill, force: boolean) =>
    run(`uninstall:${skill.id}`, async () => {
      await api.hub.uninstall(skill.id, { force });
      show({ text: `${skill.name} is uninstalled.` });
    });

  const saveSource = (repo: string) =>
    run("source", async () => {
      await api.hub.source.set(repo);
      setReload((count) => count + 1);
      show({ text: `Source is ${repo}.` });
      return true;
    });

  const cards = (list: ReadonlyArray<HubSkill>) => (
    <ul className="flex flex-col gap-3">
      {(rail && active ? [active] : list).map((skill) => (
        <li key={skill.id}>
          <HubCard
            skill={skill}
            busy={busy !== null}
            limitReached={full}
            onPreview={(item) => setPreviewId(item.id)}
            onApprove={(item) => void approve(item)}
            onReject={(item) => void reject(item)}
            onUpdate={(item) => macDesktop?setReview({skill:item,restore:false}):void update(item)}
            onUninstall={(item, force) => void uninstall(item, force)}
          />
          {macDesktop && skill.installed && <button className="text-xs underline" onClick={()=>setReview({skill,restore:true})}>Review previous version</button>}
          {skill.installed && (
            <SkillUsage runs={usage.get(`own:hub-${skill.id}`) ?? []} unavailable={historyUnavailable} />
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <OrbitPage title={meta.label} description={DESCRIPTION} pageId={meta.id} tabs={pageTabs}>
      {!macDesktop && match && skills.filter(s=>s.id===match).map(s=><details open key={s.id} className="rounded-(--surface-radius) border bg-card p-3"><summary>{s.name} · {s.agentIds.length} agents</summary><p className="my-2 text-sm">{s.description}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{s.body}</pre></details>)}
      <Tabs items={tabs} value={shown} onChange={setTab} label="Skills" panels />
      {rail&&community&&<LibraryItems key={shown}
        label={shown==="browse"?"Community skills":shown==="pending"?"Pending skills":"Installed skills"}
        items={community} active={active?.id} pick={item=>selectHub(item.id)}
        detail={item=>item.updateAvailable?"Update":undefined}
        {...(shown==="browse"?{search:{value:search,set:setSearch}}:{})}/>}
      {macDesktop && environmentId && shown==="mine" && skillsStatus.available && <Lessons key={environmentId} environment={environmentId} skills={local} refresh={query.reload}/>}
      <div role="tabpanel" id={`panel-${shown}`} aria-labelledby={`tab-${shown}`} className="flex flex-col gap-4">
        {shown === "installed" ? (
          <>
            <p className="flex flex-wrap items-center gap-3 text-[length:var(--orbit-text-body)] text-[var(--orbit-fg-2)]">
              <span className="tabular-nums">
                {limits.installed} of {limits.max} installed
              </span>
              {full ? <StatusDot tone="warn" label="Limit reached" /> : null}
            </p>
            {groups.installed.length === 0 ? (
              <EmptyState
                title="No hub skills installed"
                description="Read a skill in Browse and approve it."
                action={
                  <Button size="orbit" variant="outline" onClick={() => setTab("browse")}>
                    Open Browse
                  </Button>
                }
              />
            ) : (
              cards(installed)
            )}
          </>
        ) : null}
        {shown === "pending" ? (
          groups.pending.length === 0 ? (
            <EmptyState
              title="Nothing waits for review"
              description="A skill you read in Browse waits here until you approve or reject it."
            />
          ) : (
            cards(groups.pending)
          )
        ) : null}
        {shown === "browse" && !hubOpen ? (
          <EmptyState
            title="Community skills are not available"
            description="Orbit has no data folder, so it cannot keep skills that it downloads."
          />
        ) : null}
        {shown === "browse" && hubOpen ? (
          <>
            {macDesktop&&<p className="text-xs text-muted-foreground">Saving changes your community source. Review each SKILL.md before installing. Repository hooks and companion scripts are excluded.</p>}
            <HubSource saved={source} busy={busy !== null} onSave={saveSource} />
            {source === null ? (
              <EmptyState title="No source yet" description="Name a GitHub repo to browse its skills." />
            ) : (
              <>
                {!rail && <div className="relative">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-[var(--orbit-fg-3)]"
                  />
                  <TextInput
                    type="search"
                    aria-label="Search the hub"
                    placeholder="Search community skills"
                    className="pl-8"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                </div>}
                {foundRead === null ? (
                  <LoadState>Searching skills…</LoadState>
                ) : foundRead.error !== null ? (
                  <EmptyState title="Community skills did not load" description={foundRead.error} />
                ) : found.length === 0 ? (
                  <EmptyState
                    title="No skill matches"
                    description={
                      search.trim() === "" ? "This repo has no skill folder with a SKILL.md." : `Nothing in the hub matches "${search.trim()}". Try one word.`
                    }
                  />
                ) : (
                  cards(found)
                )}
              </>
            )}
          </>
        ) : null}
        {shown === "shared" && (
          <SharedSkills skills={skills} match={match} refresh={query.reload} usage={usage} unavailable={historyUnavailable} />
        )}
        {shown === "mine" ? (
          <SkillEditor
            skills={local.filter(s=>!match||match.startsWith("user:")||s.id===match)}
            usage={usage}
            historyUnavailable={historyUnavailable}
            readOnly={!skillsStatus.available}
            busy={busy !== null}
            onSave={(id, patch) =>
              run(`save:${id}`, async () => {
                const saved = await api.skills.update(id, patch);
                show({ text: "Skill saved." });
                return saved;
              })
            }
            onCreate={(input) =>
              run("create", async () => {
                await api.skills.create(input);
                show({ text: "Skill created." });
              })
            }
            onRemove={(id) =>
              void run(`remove:${id}`, async () => {
                await api.skills.remove(id);
                show({ text: "Skill removed." });
              })
            }
          />
        ) : null}
      </div>
      {review && <HubRevision {...review} close={(saved)=>{setReview(null);if(saved){setReload(n=>n+1);show({text:"Skill version saved."});}}}/>}
      <SkillPreview
        skill={previewed}
        busy={busy !== null}
        limitReached={full}
        onApprove={(skill) => void approve(skill)}
        onReject={(skill) => void reject(skill)}
        onClose={() => setPreviewId(null)}
      />
      {toast}
    </OrbitPage>
  );
}
