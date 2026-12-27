import {macDesktop} from "../../lib/macDefaults";
import { badgeText } from "../inbox/inboxModel";
import { useInbox } from "../inbox/useInbox";
import { PageTabs, WORK_TABS, type WorkTab } from "../pageTabs";
import type { BoardView } from "../helpers/boardViews";
import { BoardPage } from "./Board";
import { InboxPage } from "./Inbox";
import { RunHistoryPage } from "./RunHistory";

/** One page, two tabs: the task board and the inbox of what waits for the owner (ADR-015, ADR-078, ADR-079). Plans are removed (ADR-148). */
export function WorkPage({ tab = "board", agent, view, sourceRunId, machine, onMachine, onTab = () => {}, onView }: { readonly tab?: WorkTab; readonly sourceRunId?: string | undefined; readonly agent?: string | undefined; readonly view?: BoardView | undefined; readonly machine?: string | undefined; readonly onMachine?: ((machine: string) => void) | undefined; readonly onTab?: (tab: WorkTab) => void; readonly onView?: (view: BoardView) => void }) {
  const waiting = badgeText(useInbox().counts.work);
  const items = WORK_TABS.map((item) => (item.id === "inbox" && waiting ? { ...item, label: `Inbox ${waiting}` } : item));
  const tabs = macDesktop ? null : <PageTabs label="Work sections" tabs={items} active={tab} onChange={onTab} />;
  if (tab === "runs") return <RunHistoryPage tabs={tabs} machine={machine} onMachine={onMachine} />;
  return tab === "inbox" ? <InboxPage tabs={tabs} /> : <BoardPage sourceRunId={sourceRunId} tabs={tabs} agent={agent} view={view} {...(onView ? { onView } : {})} />;
}
