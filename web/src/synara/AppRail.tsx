import { navigateGroup } from "../lib/groupNavigation";
import { macDesktop } from "../lib/macDefaults";
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** The indicator shares the scroll coordinates of the icons. It never moves the links. */
function PageRail({ primary, items }: { primary: ReactNode; items: ReactNode }) {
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
  }, []);
  return (
    <nav ref={pages} aria-label="Main" className="orbit-pages">
      {!macDesktop && <span ref={indicator} hidden aria-hidden className="orbit-rail-selection" />}
      {primary}
      <div className="orbit-pins" role="group" aria-label="Pinned pages">
        {items}
      </div>
    </nav>
  );
}

/** Keep both controllers mounted. Only the conversation pane changes visibility. */
export function AppRail({
  header, primary, items, threads, bottomItems, expanded, labels,
}: {
  readonly header?: ReactNode;
  readonly primary: ReactNode;
  readonly items: ReactNode;
  readonly threads?: ReactNode;
  readonly bottomItems: ReactNode;
  readonly expanded: boolean;
  /** Shows the name beside each icon. */
  readonly labels: boolean;
}) {
  return (
    <div className="orbit-side-by-side">
      <div onKeyDown={navigateGroup} className="orbit-navigation" data-labels={labels || undefined} data-testid="orbit-rail">
        <PageRail primary={primary} items={items} />
        <nav aria-label="Sidebar controls" className="orbit-utilities">
          {bottomItems}
        </nav>
      </div>
      {threads && (
        <div className="orbit-conversations" hidden={!expanded}>
          {header}
          {threads}
        </div>
      )}
    </div>
  );
}
