import { LibraryRail } from "../nav/LibraryItems";
import { macDesktop } from "../../lib/macDefaults";
import { ReportManager } from "../overview/TaskWidget";
import { AppWindow, Puzzle, Search, Wrench } from "lucide-react";
import { useState } from "react";
import { LibrarySearch } from "./LibrarySearch";
import { LIBRARY_TABS, PageTabs, type LibraryTab } from "../pageTabs";
import { RailGroup, RailPane, RailRow, useRailListOpen } from "../nav/RailPane";
import { PluginsPage } from "./Plugins";
import { SkillsPage, type SkillView } from "./Skills";

import { AppsPage } from "./Apps";

const TAB_ICON = { skills: Wrench, plugins: Puzzle, artifacts: AppWindow } as const;

export function LibraryPage({
  tab = "skills",
  skillView,
  item,
  onTab = () => {},
}: {
  readonly tab?: LibraryTab;
  readonly item?: string | undefined;
  readonly skillView?: SkillView | undefined;
  readonly onTab?: (tab: LibraryTab, id?: string) => void;
}) {
  const [open, show] = useState(false);
  const [selection, select] = useState<{ id: string; tab: LibraryTab } | null>(null);
  const match = macDesktop ? item : selection?.tab === tab ? selection.id : undefined;
  const listOpen = useRailListOpen();
  const openTab = (tab: LibraryTab) => {
    select(null);
    onTab(tab);
  };
  const tabs = (
    <>
      <RailPane fallback={null}>
        <RailGroup label="Sections">
          {LIBRARY_TABS.map(({ id, label }) => {
            const Icon = TAB_ICON[id];
            return (
              <RailRow
                key={id}
                active={tab === id}
                icon={<Icon aria-hidden />}
                onClick={() => openTab(id)}
              >
                {label}
              </RailRow>
            );
          })}
        </RailGroup>
      </RailPane>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-auto">
          <div hidden={listOpen}>
            <PageTabs
              label="Library sections"
              tabs={LIBRARY_TABS}
              active={tab}
              onChange={openTab}
            />
          </div>
        </div>
        <button
          type="button"
          className="bt-action"
          aria-expanded={open}
          aria-controls="library-search"
          title="Search, collections and usage"
          onClick={() => show(!open)}
        >
          <Search aria-hidden size={14} />
          {macDesktop ? "Browse all" : "Search all library sections"}
        </button>
        <ReportManager />
      </div>
      {/* The search stays mounted, so its voice actions work while the panel is closed. */}
      <div id="library-search" hidden={!open}>
        <LibrarySearch
          expanded={macDesktop && open}
          reveal={() => show(true)}
          pick={(tab, id) => {
            select({ id, tab });
            show(false);
            onTab(tab, macDesktop ? id : undefined);
          }}
        />
      </div>
      {match && (
        <button
          className="self-start text-xs underline"
          onClick={() => {
            select(null);
            onTab(tab);
          }}
        >
          Showing library match · Show all
        </button>
      )}
    </>
  );
  return (
    <LibraryRail value={listOpen}>
      {tab === "artifacts" ? (
        <AppsPage match={match} tabs={tabs} />
      ) : tab === "plugins" ? (
        <PluginsPage match={match} tabs={tabs} />
      ) : (
        <SkillsPage
          key={match ?? skillView ?? "installed"}
          match={match}
          initialView={match ? "mine" : (skillView ?? "installed")}
          tabs={tabs}
        />
      )}
    </LibraryRail>
  );
}
