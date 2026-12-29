import {macDesktop} from "../../lib/macDefaults";
import {ReviewPanel} from "../ui/ReviewPanel";
import { BugBots } from "../automations/BugBots";
import { Bot, CalendarClock, Workflow as WorkflowIcon } from "lucide-react";
import {useMemo,useState} from "react";
import { AutomationSearch } from "../automations/AutomationSearch";
import {useVoiceActions} from "../voice/voiceActions";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SidebarInset } from "../../components/ui/sidebar";
import { RouteSurface, RouteSurfaceHeader, RouteTitle } from "../../synara/RouteSurface";
import { AUTOMATIONS_TABS, PageTabs, type AutomationsTab } from "../pageTabs";
import { orbitPageMeta } from "../orbitPages";
import { RailGroup, RailPane, RailRow, useRailListOpen } from "../nav/RailPane";
import { AutomationsWorkspace } from "../automations/Workspace";
import { ScheduledPage } from "./Scheduled";
import "../orbit.css";
import "../../sky/workspace.css";

const meta = orbitPageMeta("automations");

export function AutomationsPage({
  tab = "workflows",
  onTab, initial=null,
}: {
  initial?:string|null|undefined;
  readonly tab?: AutomationsTab;
  readonly onTab: (tab: AutomationsTab) => void;
}) {
  const [search,setSearch] = useState("");
  const searchValue = useMemo(() => ({ search, setSearch }), [search]);
  useVoiceActions([
    { phrases: ["search automations"], prefix: "search automations", run: (value) => {
      setSearch(value);
      return value ? "Filtering automations by " + value : "Showing all automations";
    }},
    { phrases: ["clear automation search"], run: () => {
      setSearch("");
      return "Automation search cleared";
    }},
  ]);
  const [workflow,setWorkflow]=useState<string|null>(initial);
  useVoiceActions([{phrases:["show workflow builder"],run:()=>{onTab("workflows");return "Workflows"}}]);
  const listOpen = useRailListOpen();
  const area = workspaceAreaProps("home", 1, meta.label);
  return (
    <SidebarInset
      {...area}
      role="main"
      data-orbit-page={meta.id}
      data-review-host={macDesktop?"":undefined}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none text-[var(--orbit-fg)]"
    >
      <RailPane fallback={null}>
        <RailGroup label="Views">
          {AUTOMATIONS_TABS.map(({ id, label }) => (
            <RailRow key={id} active={tab === id} icon={id === "bots" ? <Bot aria-hidden /> : id === "schedules" ? <CalendarClock aria-hidden /> : <WorkflowIcon aria-hidden />}
              onClick={() => onTab(id)}>{label}</RailRow>
          ))}
        </RailGroup>
      </RailPane>
      <RouteSurface>
        <RouteSurfaceHeader>
          <RouteTitle title={meta.label} icon={meta.icon} description={meta.description} />
          <div hidden={listOpen}>
            <PageTabs
              label="Automation views"
              tabs={AUTOMATIONS_TABS}
              active={tab}
              onChange={onTab}
            />
          </div>
          <input type="search" aria-label="Search automations" placeholder="Search automations…"
            className="my-1 ml-auto h-8 w-60 min-w-0 rounded-lg border bg-foreground/2 px-3 text-ui max-sm:order-last max-sm:mb-3 max-sm:w-full"
            value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
        </RouteSurfaceHeader>
        <AutomationSearch value={searchValue}>
        {tab === "bots" ? <BugBots search={search} /> : tab === "schedules" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <ScheduledPage workflow={id=>{setSearch("");setWorkflow(id);onTab("workflows")}} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1">
            <AutomationsWorkspace initial={workflow}/>
          </div>
        )}
        </AutomationSearch>
      </RouteSurface>
      {macDesktop&&<ReviewPanel/>}
    </SidebarInset>
  );
}
