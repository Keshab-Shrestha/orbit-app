import { macDesktop } from "../../lib/macDefaults";
import { ReportManager } from "../overview/TaskWidget";
import { useState } from "react";
import { LibrarySearch } from "./LibrarySearch";
import { LIBRARY_TABS, PageTabs, type LibraryTab } from "../pageTabs";
import { PluginsPage } from "./Plugins";
import { SkillsPage, type SkillView } from "./Skills";

import { AppsPage } from "./Apps";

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
  const tabs = (
    <>
      {!macDesktop && <ReportManager />}
      <details className="text-sm" open={open} onToggle={(e) => show(e.currentTarget.open)}>
        <summary className="cursor-pointer text-muted-foreground">
          {macDesktop
            ? "Browse all · Search, collections and usage"
            : "Search all library sections"}
        </summary>
        <LibrarySearch
          expanded={macDesktop && open}
          reveal={() => show(true)}
          pick={(tab, id) => {
            select({ id, tab });
            show(false);
            onTab(tab, macDesktop ? id : undefined);
          }}
        />
      </details>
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
      <PageTabs
        label="Library sections"
        tabs={LIBRARY_TABS}
        active={tab}
        onChange={(tab) => {
          select(null);
          onTab(tab);
        }}
      />
      {macDesktop && (
        <details className="self-end text-sm">
          <summary className="cursor-pointer">Widgets</summary>
          <ReportManager />
        </details>
      )}
    </>
  );
  if (tab === "artifacts") return <AppsPage match={match} tabs={tabs} />;
  return tab === "plugins" ? (
    <PluginsPage match={match} tabs={tabs} />
  ) : (
    <SkillsPage
      key={match ?? skillView ?? "installed"}
      match={match}
      initialView={match ? "mine" : (skillView ?? "installed")}
      tabs={tabs}
    />
  );
}
