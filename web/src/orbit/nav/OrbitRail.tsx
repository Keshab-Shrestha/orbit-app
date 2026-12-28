import {activeWorkspace} from "../overview/workspaceChoice";
import {useProjects} from "../../state/entities";
import { macDesktop } from "../../lib/macDefaults";
import { SortablePin, SortablePins } from "./SortablePins";
import {useWorkerContext} from "../voice/workerContext";
import { LiquidFrame } from "../../motion/OrbitMotion";
import { OrbitAppIcon } from "../../components/OrbitAppIcon";
import { PhoneNav } from "./PhoneNav";
import { usePhoneLayout } from "../usePhoneLayout";
import { SidebarShortcuts, type ShortcutPage } from "./SidebarShortcuts";
import { AppRail } from "../../synara/AppRail";
import { useVoiceActions } from "../voice/voiceActions";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useCommandsEnabled } from "../voice/commandPreferences";
import { useVoiceRuntime, useVoiceState } from "../voice/voiceRuntime";
import { PanelLeftOpenIcon, InboxIcon, ActivityIcon, MicIcon, SquareIcon, ChartNoAxesColumnIcon, MessagesSquareIcon, SettingsIcon, ChevronsLeftIcon, ChevronsRightIcon, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ComponentProps, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { readPullRequestListPreferences } from "../../components/pullRequest/pullRequestListPreferences";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useSidebar, useSidebarVisibility } from "../../components/ui/sidebar";
import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { usePullRequestsSupported } from "../../state/environments";
import { ORBIT_PAGES, type OrbitPageId } from "../orbitPages";
import "../orbit.css";
import { isAppModalPage, useNavigateToMainApp } from "../../components/sidebar/mainAppLocation";
import { isChatPanePath, isRailPathActive, railListLabel } from "./railModel";
import { badgeText } from "../inbox/inboxModel";
import { useInbox } from "../inbox/useInbox";
import { moveId, orderIds, readRailOrder, shiftId, writeRailOrder } from "./railOrder";
import { MoreMenu } from "./MoreMenu";
import { useRailExpanded } from "./railExpanded";
import {
  PULL_REQUESTS_ID,
  USAGE_ID,
  hiddenBadgeTotal,
  railDestinationIds,
  readRailPinned,
  splitRail,
  togglePinned,
  writeRailPinned,
} from "./railPins";

/** One place the rail or the More menu can open. Pull requests opens with its saved list filters, so it has no `to`. */
type RailDest = {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
} & ({ readonly pr: true } | { readonly pr?: false; readonly to: `/orbit/${OrbitPageId}` | "/usage" });

export const ITEM_CLASS =
  "group relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[active=true]:bg-[var(--color-background-button-secondary)] data-[active=true]:text-foreground data-[active=true]:ring-1 data-[active=true]:ring-inset data-[active=true]:ring-border motion-safe:transition-colors data-[dragging=true]:opacity-40 [&_svg]:size-5";

/** Wraps one rail control with its label tooltip. The label also names it for screen readers. The expanded rail needs no tooltip. */
function RailTip({ label, children }: { label: string; children: ReactNode }) {
  const { expanded } = useRailExpanded();
  const listOpen = useSidebarVisibility();
  return (
    <Tooltip>
      {children}
      {(!expanded || listOpen) && <TooltipPopup side="right">{label}</TooltipPopup>}
    </Tooltip>
  );
}

function VoiceControl() {
  const worker=useWorkerContext();
  const runtime = useVoiceRuntime();
  const { phase, mode } = useVoiceState();
  const enabled = useCommandsEnabled();
  if (!runtime || !enabled) return null;
  const recording = phase === "listening" && mode === "command";
  const label = recording ? "Finish voice command" : "Voice command";
  return (
    <RailTip label={worker?label+" · "+worker.name+" · "+worker.status:label}>
      <TooltipTrigger render={
        <button type="button" className={ITEM_CLASS} data-active={recording}
          aria-label={label} aria-pressed={recording}
          disabled={phase === "transcribing" || (phase === "listening" && !recording)}
          onClick={() => recording ? runtime.controller.holdUp() : runtime.controller.holdDown("command")}>
          {recording ? <SquareIcon aria-hidden /> : <MicIcon aria-hidden />}
          <span>{recording ? "Finish listening" : "Voice"}</span>
        </button>
      } />
    </RailTip>
  );
}

/** What one draggable rail icon needs. A drag, a drop or Alt+Up and Alt+Down moves the icon (ADR-078). */
interface RailDrag {
  readonly dragging: boolean;
  readonly onDragStart: (event: DragEvent<HTMLAnchorElement>) => void;
  readonly onDragOver: (event: DragEvent<HTMLAnchorElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLAnchorElement>) => void;
  readonly onDragEnd: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

function RailLink({
  label,
  active,
  children,
  drag,
  badge,
  inbox,
  ...linkProps
}: {
  label: string;
  active: boolean;
  children: ReactNode;
  drag?: RailDrag;
  /** A count of what waits for the owner, like the number on a messaging app (ADR-079). */
  badge?: string | null;
  inbox?: boolean;
} & Pick<ComponentProps<typeof Link>, "to" | "onClick">) {
  const named = badge ? `${label}, ${badge} waiting` : label;
  return (
    <RailTip label={named}>
      <TooltipTrigger
        render={
          <Link
            {...linkProps}
            {...(inbox ? {to: "/orbit/work" as const, search: {tab:"inbox" as const}} : {})}
            aria-label={named}
            aria-current={active ? "page" : undefined}
            data-active={active}
            data-dragging={drag?.dragging ? "true" : undefined}
            className={ITEM_CLASS}
            {...(drag
              ? {
                  draggable: !macDesktop,
                  onDragStart: drag.onDragStart,
                  onDragOver: drag.onDragOver,
                  onDrop: drag.onDrop,
                  onDragEnd: drag.onDragEnd,
                  onKeyDown: drag.onKeyDown,
                }
              : {})}
          />
        }
      >
        {children}
        {badge ? (
          <span
            aria-hidden="true"
            data-slot="orbit-rail-badge"
            className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--orbit-accent)] px-1 text-[length:var(--orbit-text-caption)] leading-none font-semibold tabular-nums text-[var(--orbit-accent-on)] ring-2 ring-sidebar shadow-xs"
          >
            {badge}
          </span>
        ) : null}
      </TooltipTrigger>
    </RailTip>
  );
}

function RailButton({
  label,
  active,
  pressed,
  chatNavigation,
  onKeyDown,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  pressed?: boolean;
  chatNavigation?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <RailTip label={label}>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-chat-navigation={chatNavigation ? "" : undefined}
            aria-expanded={chatNavigation ? pressed : undefined}
            aria-pressed={chatNavigation ? undefined : pressed}
            aria-current={active ? "page" : undefined}
            data-active={active ?? pressed ?? false}
            className={ITEM_CLASS}
            onKeyDown={onKeyDown}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
    </RailTip>
  );
}

/** Desktop shares one resizable sidebar with the live thread list. */
export function OrbitRail({
  header,
  children,
  onSearchChats,
  chatCounts,
}: {
  chatCounts?: { attention: number; finished: number };
  header?: ReactNode;
  children?: ReactNode;
  onSearchChats?: () => void;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const { toggleSidebar, setOpen, setOpenMobile, isMobile } = useSidebar();
  const navigateToMainApp = useNavigateToMainApp();
  const chatsOpen = useSidebarVisibility();
  const rail = useRailExpanded();
  const projects = useProjects();
  const pullRequestsSupported = usePullRequestsSupported();
  const orbitEnabled = !isLocalEnvironmentDisabled();

  const inInbox = useLocation({ select: l => l.pathname === "/orbit/work" && new URLSearchParams(l.searchStr).get("tab") === "inbox" });
  const inboxCounts = useInbox().counts;
  const countFor = (id: string): number =>
    id === "work"
      ? (macDesktop ? 0 : inboxCounts.work)
      : id === "apps"
        ? inboxCounts.proposals
        : id === "memory"
          ? inboxCounts.memory
          : id === "library"
            ? inboxCounts.skills + inboxCounts.proposals
            : 0;
  const badgeFor = (id: string): string | null => badgeText(countFor(id));
  // The Orbit page icons can be dragged into another order (ADR-078). The order is kept in local storage.
  const dests: RailDest[] = [
    ...ORBIT_PAGES.filter((page) => !["backup", "projects", "apps"].includes(page.id)).map(
      (page): RailDest => ({ id: page.id, label: page.label, icon: page.icon, to: page.path }),
    ),
    ...(pullRequestsSupported
      ? [{ id: PULL_REQUESTS_ID, label: "Source control", icon: PullRequestGlyph.pullRequest, pr: true } satisfies RailDest]
      : []),
    { id: USAGE_ID, label: "Usage", icon: ChartNoAxesColumnIcon, to: "/usage" },
  ];
  const defaultIds = railDestinationIds(
    dests.filter((dest) => dest.id !== PULL_REQUESTS_ID && dest.id !== USAGE_ID).map((dest) => dest.id),
    pullRequestsSupported,
  );
  const [savedOrder, setSavedOrder] = useState(() => readRailOrder(defaultIds));
  const [pinned, setPinned] = useState(() => readRailPinned(defaultIds, macDesktop ? defaultIds : undefined));
  const destinationsKey = JSON.stringify(defaultIds);
  useEffect(()=>{
    const sync = () => {
      const known: string[] = JSON.parse(destinationsKey);
      setPinned(readRailPinned(known, macDesktop ? known : undefined));
    };
    window.addEventListener("orbit-pins",sync);
    window.addEventListener("storage",sync);
    return ()=>{ window.removeEventListener("orbit-pins",sync);window.removeEventListener("storage",sync); };
  },[destinationsKey]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const ids = orderIds(defaultIds, savedOrder).filter(id => id!=="fleet" && id!==USAGE_ID);
  const { shown, more } = splitRail(ids, pinned);
  const destById = (id: string) => dests.find((dest) => dest.id === id);
  const shownDests = shown.flatMap((id) => destById(id) ?? []);
  const moreEntries = ids.flatMap((id) => {
    const dest = destById(id);
    return dest ? [{
      id,
      label: dest.label,
      icon: dest.icon,
      badge: badgeFor(id),
      pinned: pinned.includes(id),
      active: isRailPathActive(pathname, dest.pr ? "/pull-requests" : dest.to),
    }] : [];
  });
  const openDest = (id: string) => {
    if (id === "inbox") { void navigate({to:"/orbit/work",search:{tab:"inbox"}}); return; }
    const dest = destById(id);
    if (!dest) return;

    if (dest.pr) {
      const current = macDesktop && pathname==="/orbit/workspace" ? activeWorkspace() : null;
      const matches = current && projects.filter(p=>!p.isScratch && p.archivedAt==null && p.environmentId===current.machine && p.workspaceRoot===current.path);
      const project = matches?.length===1 ? matches[0] : undefined;
      const previous = readPullRequestListPreferences();
      void navigate({to:"/pull-requests",search:current ? {
        involvement:previous.involvement,state:previous.state,
        ...(project ? {projectId:project.id,environmentId:project.environmentId} : {})
      } : previous});
    }
    else void navigate({ to: dest.to });
  };
  const changePinned = (id: string) => {
    const next = togglePinned(pinned, id, defaultIds);
    setPinned(next);
    writeRailPinned(next);
  };
  const changeOrder = (next: string[]) => {
    setSavedOrder(next);
    writeRailOrder(next);
  };
  // Hidden pages retain their slots when two visible icons change places.
  const orderPins = (next: string[]) => {
    const visible = ids.filter(id => shown.includes(id));
    changeOrder(ids.map(id => next[visible.indexOf(id)] ?? id));
  };
  const dragFor = (id: string): RailDrag => ({
    dragging: draggingId === id,
    onDragStart: (event) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
      setDraggingId(id);
    },
    onDragOver: (event) => {
      if (draggingId !== null) event.preventDefault();
    },
    onDrop: (event) => {
      event.preventDefault();
      if (draggingId !== null) changeOrder(moveId(ids, draggingId, id));
      setDraggingId(null);
    },
    onDragEnd: () => setDraggingId(null),
    onKeyDown: (event) => {
      if (!event.altKey || (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key))) return;
      event.preventDefault();
      orderPins(shiftId(shown, id, ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1));
    },
  });
  // Explicitly reopen the pane even if the user hid it on the previous chat.
  const onChatsClick = () => {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    if (!isChatPanePath(pathname)) void navigateToMainApp();
    else if (onSearchChats) requestAnimationFrame(onSearchChats);
  };

  useVoiceActions([
    { phrases: ["open chats", "show chats", "open conversations", "show conversations"],
      run: () => { onChatsClick(); return "Conversations opened."; } },
    ...(chatsOpen ? [{ phrases: ["hide conversations", "close conversations", "hide chats panel", "close chats panel"],
      run: () => { toggleSidebar(); return "Conversations hidden."; } }] : []),
    ...(rail.hasRoom ? [rail.expanded && !chatsOpen
      ? { phrases: ["collapse the rail", "hide page names"], run: () => { rail.setExpanded(false); return "Page names hidden."; } }
      : { phrases: ["expand the rail", "show page names"], run: () => { rail.setExpanded(true); if (chatsOpen) toggleSidebar(); return "Page names shown."; } }] : []),
  ]);

  if (usePhoneLayout() && orbitEnabled) {
    return <PhoneNav home={isRailPathActive(pathname, "/orbit/dashboard")} entries={[{id:"inbox",label:"Inbox",icon:InboxIcon,badge:badgeText(inboxCounts.attention),pinned:true,active:inInbox},...moreEntries,...dests.filter(d=>d.id==="fleet"||d.id===USAGE_ID).map(d=>({id:d.id,label:d.label,icon:d.icon,badge:null,pinned:true,active:!d.pr&&isRailPathActive(pathname,d.to)}))]} chats={isChatPanePath(pathname)}
      settings={isRailPathActive(pathname, "/settings")} onOpen={openDest}
      onChats={onChatsClick}
      onSettings={() => void navigate({ to: "/settings" })} />;
  }

  const renderPin = (dest: RailDest) => dest.pr ? (
      <RailButton
        key={dest.id}
        label={dest.label}
        active={isRailPathActive(pathname, "/pull-requests")}
        onKeyDown={dragFor(dest.id).onKeyDown}
        onClick={() => openDest(dest.id)}
      >
        <dest.icon aria-hidden="true" /><span>{dest.label}</span>
      </RailButton>
    ) : (
      <RailLink
        key={dest.id}
        to={dest.to}
        label={dest.label}
        active={!inInbox && isRailPathActive(pathname, dest.to)}
        drag={dragFor(dest.id)}
        badge={badgeFor(dest.id)}
        onClick={railListLabel(dest.to) ? () => setOpen(true) : undefined}
      >
        <dest.icon aria-hidden="true" /><span>{dest.label}</span>
      </RailLink>
    );

  const home = (
    <Link to="/orbit/dashboard" aria-label="Orbit home" data-testid="orbit-logo"
          aria-current={pathname === "/orbit/dashboard" ? "page" : undefined}
          title="Home"
          className="relative inline-flex size-8 shrink-0 items-center justify-center rounded-lg focus-visible:ring-2">
          <span className="relative grid size-8 shrink-0 place-items-center" data-orbit-mark="">
            <OrbitAppIcon className="size-6 rounded-lg" />
            <LiquidFrame />
          </span>
          <span>Home</span>
        </Link>
  );
  const pages:ShortcutPage[] = [
    ...dests.filter(d=>d.id==="dashboard").map(d=>({id:d.id,icon:d.icon,label:d.label,active:pathname==="/orbit/dashboard"})),
    {id:"chats",label:"Chats",icon:MessagesSquareIcon,active:isChatPanePath(pathname),
      badge:badgeText(chatCounts?.attention??0),reason:"need your attention"},
    ...(macDesktop&&orbitEnabled?[{id:"inbox",label:"Inbox",icon:InboxIcon,active:inInbox,badge:badgeText(inboxCounts.attention),reason:"waiting for you"}]:[]),
    ...(orbitEnabled?moreEntries:[]),
    ...(orbitEnabled?[{id:"fleet",label:"Activity",icon:ActivityIcon,active:pathname==="/orbit/fleet"}]:[]),
    {id:USAGE_ID,label:"Usage",icon:ChartNoAxesColumnIcon,active:pathname==="/usage"},
    {id:"settings",label:"Settings",icon:SettingsIcon,active:isRailPathActive(pathname,"/settings")},
  ];
  return (
    <AppRail
      shortcuts={<SidebarShortcuts pages={pages} home={home} onCollapse={toggleSidebar}
        onOpen={id=>{
          if(id==="chats")onChatsClick();
          else if(id==="settings")void navigate({to:"/settings"});
          else openDest(id);
        }}/>}
      expanded={!!children && chatsOpen}
      labels={rail.expanded && !chatsOpen}
      listLabel={railListLabel(pathname)}
      header={header}
      threads={children}
      primary={<>
        {home}
        {children && !chatsOpen && !isMobile && !isAppModalPage(pathname) && (
          <RailButton label="Expand sidebar" active={false} onClick={()=>setOpen(true)}>
            <PanelLeftOpenIcon aria-hidden/><span>Expand sidebar</span>
          </RailButton>
        )}
        <RailButton
          label={macDesktop && !chatsOpen && chatCounts && (chatCounts.attention || chatCounts.finished)
            ? `Chats · Needs you (${chatCounts.attention}) · Unread completions (${chatCounts.finished})`
            : "Chats"}
          chatNavigation
          pressed={chatsOpen && isChatPanePath(pathname)}
          active={isChatPanePath(pathname)}
          onClick={onChatsClick}
        >
          <MessagesSquareIcon aria-hidden="true" /><span>Chats</span>
          {macDesktop&&!chatsOpen&&chatCounts&&<>
            {chatCounts.attention>0&&<b className="orbit-count" aria-hidden>{badgeText(chatCounts.attention)}</b>}
            {chatCounts.finished>0&&<b className="orbit-count is-finished" aria-hidden>{badgeText(chatCounts.finished)}</b>}
          </>}
        </RailButton>
        {macDesktop && orbitEnabled && <RailLink label="Inbox" to="/orbit/work" inbox active={inInbox} badge={badgeText(inboxCounts.attention)}>
          <InboxIcon aria-hidden="true" /><span>Inbox</span>
        </RailLink>}
      </>} items={orbitEnabled && (macDesktop ? (
        <SortablePins grid={!!children && chatsOpen} ids={shown} move={(from, to) => orderPins(moveId(shown, from, to))}>
          {shownDests.map(dest => (
            <SortablePin key={dest.id} id={dest.id}>{renderPin(dest)}</SortablePin>
          ))}
        </SortablePins>
      ) : shownDests.map(renderPin))} bottomItems={<>
        {!macDesktop && <MoreMenu
          entries={moreEntries}
          hiddenCount={hiddenBadgeTotal(more, countFor)}
          triggerClassName={ITEM_CLASS}
          onOpen={openDest}
          onTogglePin={changePinned}
        />}
        {orbitEnabled && <RailLink label="Activity" to="/orbit/fleet" active={pathname==="/orbit/fleet"}>
          <ActivityIcon aria-hidden/><span>Activity</span>
        </RailLink>}
        <RailLink label="Usage" to="/usage" active={pathname==="/usage"}>
          <ChartNoAxesColumnIcon aria-hidden/><span>Usage</span>
        </RailLink>
        <span aria-hidden className="orbit-rail-divider" />
        <VoiceControl />
        <RailLink label="Settings" to="/settings" active={isRailPathActive(pathname, "/settings")}>
          <SettingsIcon aria-hidden="true" /><span>Settings</span>
        </RailLink>
        {rail.hasRoom && !chatsOpen && <RailTip label="Show page names">
          <TooltipTrigger render={
            <button type="button" className={ITEM_CLASS} aria-label="Page names" aria-expanded={rail.expanded}
              onClick={() => rail.setExpanded(!rail.expanded)}>
              {rail.expanded ? <ChevronsLeftIcon aria-hidden /> : <ChevronsRightIcon aria-hidden />}
              <span>Collapse</span>
            </button>
          } />
        </RailTip>}
      </>} />
  );
}
