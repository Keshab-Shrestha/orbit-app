import { navigateGroup } from "../lib/groupNavigation";
import { macDesktop } from "../lib/macDefaults";
import { RailBack, setRailSlot } from "../orbit/nav/RailPane";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** The indicator shares the scroll coordinates of the icons. It never moves the links. */
function PageRail({ primary, items, joined }: { primary: ReactNode; items: ReactNode; joined: boolean }) {
  const pages = useRef<HTMLElement>(null);
  const indicator = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const nav = pages.current;
    const mark = indicator.current;
    if (!nav || !mark) return;
    const update = () => {
      const active = nav.querySelector<HTMLElement>('[aria-current="page"], [data-active="true"]');
      mark.hidden = !active;
      if (!active) return;
      const y = active.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
      mark.style.transform = `translateY(${y}px)`;
    };
    update();
    const changes = new MutationObserver(update);
    changes.observe(nav, { subtree: true, childList: true, attributeFilter: ["aria-current", "data-active"] });
    const resize = new ResizeObserver(update);
    resize.observe(nav);
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, [joined]);
  return (
    <nav ref={pages} aria-label="Main" className="orbit-pages">
      {!macDesktop && !joined && <span ref={indicator} hidden aria-hidden className="orbit-rail-selection" />}
      {primary}
      <div className="orbit-pins" role="group" aria-label="Pinned pages">
        {items}
      </div>
    </nav>
  );
}

/** Keep both controllers mounted. Only the open list changes visibility. */
export function AppRail({
  header, primary, items, threads, bottomItems, expanded, labels, shortcuts, listLabel = null,
}: {
  readonly header?: ReactNode;
  readonly shortcuts?: ReactNode;
  readonly primary: ReactNode;
  readonly items: ReactNode;
  readonly threads?: ReactNode;
  readonly bottomItems: ReactNode;
  readonly expanded: boolean;
  /** Shows the name beside each icon. */
  readonly labels: boolean;
  /** The page whose own list replaces the conversations. */
  readonly listLabel?: string | null;
}) {
  const joined = expanded && !!threads;
  const navigation = {
    className: "orbit-navigation",
    "data-labels": labels && !joined || undefined,
    onKeyDown: joined ? navigateGroup : undefined,
  };
  return (
    <div className="orbit-side-by-side" data-testid="orbit-rail" data-joined={joined || undefined}
      onKeyDown={joined ? undefined : navigateGroup}>
      {joined && shortcuts ? shortcuts : (
        <div {...navigation}>
          <PageRail primary={primary} items={items} joined={joined} />
        </div>
      )}
      {threads && (
        <>
          <div className="orbit-conversations" hidden={!expanded || listLabel !== null}>
            {header}
            {threads}
          </div>
          <div className="orbit-conversations" role="region" aria-label={`${listLabel ?? "Page"} list`} hidden={!expanded || listLabel === null}>
            {!shortcuts && <RailBack label={listLabel ?? ""} />}
            <div ref={setRailSlot} className="orbit-rail-list" />
          </div>
        </>
      )}
      <div {...navigation}>
        <nav aria-label="Sidebar controls" className="orbit-utilities">
          {bottomItems}
        </nav>
      </div>
    </div>
  );
}
