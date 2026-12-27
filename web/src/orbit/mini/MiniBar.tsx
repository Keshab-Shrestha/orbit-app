import { macDesktop } from "../../lib/macDefaults";
import { MenuHub } from "./MenuHub";
import { useEffect } from "react";

import "../orbit.css";
import { miniLayout } from "./miniLogic";
import { Pill, PanelView } from "./PanelView";
import { isPanelView, PANEL_CLOSE_HREF, panelTitle } from "./panelLogic";
import { useMiniData, useQuickMessage, useViewportHeight } from "./useMini";

// ADR-107, changed by ADR-108. One page, two windows:
// - `/mini?view=panel`: the dropdown panel under the menu-bar icon.
// - `/mini`: the floating bar. It rests as a pill and grows to the same card.
// Both set the title of the page to `Orbit|<needs you>|<running>|<on, off or error>`. The desktop shell reads it for the badge.

/** Asks the desktop shell to hide the panel. The shell cancels the navigation. */
const closePanel = () => window.location.assign(PANEL_CLOSE_HREF);

function useStatusTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}

function Panel() {
  const { status, sections, telegram } = useMiniData();
  const quick = useQuickMessage();
  useStatusTitle(panelTitle(status));
  return <PanelView variant="panel" sections={sections} telegram={telegram} quick={quick} onEscape={closePanel}>
    {macDesktop ? <MenuHub quick={quick} sections={sections} telegram={telegram} /> : null}
  </PanelView>;
}

function FloatingBar() {
  const height = useViewportHeight();
  const { status, sections, telegram } = useMiniData();
  const quick = useQuickMessage();
  useStatusTitle(panelTitle(status));
  if (miniLayout(height) === "collapsed") {
    return (
      <Pill
        waiting={status.waiting}
        running={status.running}
        telegram={telegram.tone}
        telegramLabel={`Telegram ${telegram.text}`}
      />
    );
  }
  return <PanelView variant="bar" sections={sections} telegram={telegram} quick={quick} />;
}

export function MiniBar() {
  return isPanelView(window.location.search) ? <Panel /> : <FloatingBar />;
}
