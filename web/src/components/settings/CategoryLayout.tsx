import {
  Activity,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useLocation } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useVoiceActions } from "../../orbit/voice/voiceActions";
import { cancelPendingConfirmation } from "../../orbit/voice/confirmation";
import { SETTINGS_TABS, type SettingsPath } from "./settingsSections";

export const EmbeddedSettings = createContext(false);
const Visible = createContext(true);
const AdvancedSlot = createContext<HTMLElement | null | undefined>(undefined);
export function AdvancedContent({ children }: { children: ReactNode }) {
  const visible = useContext(Visible);
  const slot = useContext(AdvancedSlot);
  if (slot === undefined) return <>{children}</>;
  if (!slot) return null;
  return createPortal(
    <Activity mode={visible ? "visible" : "hidden"}>
      <AdvancedSlot.Provider value={undefined}>{children}</AdvancedSlot.Provider>
    </Activity>,
    slot,
  );
}
export function useCategorySlot() {
  return useContext(EmbeddedSettings);
}
export function CategoryLayout({ children }: { children: ReactNode }) {
  const { pathname, hash, search, state } = useLocation();
  const tab = (search as { tab?: string }).tab;
  const destinations = SETTINGS_TABS[pathname as SettingsPath];
  const deep =
    tab === "advanced" ||
    (!!tab &&
      destinations?.some((t) => t.id === tab) &&
      tab !== destinations[0]?.id &&
      !["access", "channels", "devices", "archived", "computer"].includes(tab));
  const [expanded, setExpanded] = useState(!!deep);
  const [mounted, setMounted] = useState(!!deep);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  function reveal(show: boolean, focus = true) {
    if (show) setMounted(true);
    else cancelPendingConfirmation();
    setExpanded(show);
    if (focus)
      requestAnimationFrame(() => {
        trigger.current?.focus({ preventScroll: true });
        trigger.current?.scrollIntoView({ block: "nearest" });
      });
    return show ? "Advanced settings expanded." : "Advanced settings collapsed.";
  }
  // Clearing a handled search hash is bookkeeping. A tab jump at that point
  // would steal focus from the row and undo its scroll position.
  const handledTab = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (hash || !tab) handledTab.current = tab;
    if (deep) {
      reveal(true, false);
      return;
    }
    if (!hash || !slot) return;
    // A missing row may still be loading in the normal page. Mount the
    // portal hidden and only open it when the requested row belongs to it.
    const revealIfInside = () => {
      const target = document.getElementById(hash);
      if (!target || !slot.contains(target)) return false;
      reveal(true, false);
      return true;
    };
    if (revealIfInside() || document.getElementById(hash)) return;
    const observer = new MutationObserver(() => {
      if (revealIfInside()) observer.disconnect();
    });
    observer.observe(slot, { childList: true, subtree: true });
    setMounted(true);
    return () => observer.disconnect();
  }, [tab, hash, deep, slot]);
  useEffect(() => {
    if (hash) {
      const target = document.getElementById(hash);
      if (
        target &&
        target.getClientRects().length &&
        (target.hasAttribute("data-setting-panel") || target.id === "model-helpers")
      ) {
        target.scrollIntoView({ block: "start" });
        target.focus({ preventScroll: true });
      }
      return;
    }
    if (
      state.settingsHandledTarget ||
      !tab ||
      handledTab.current === tab ||
      !slot ||
      (deep && !expanded)
    )
      return;
    const frame = requestAnimationFrame(() => {
      const row = body.current?.querySelector<HTMLElement>(
        '[data-setting-panel="' + CSS.escape(tab) + '"]',
      );
      const target = row ?? (deep ? trigger.current : null);
      handledTab.current = tab;
      target?.scrollIntoView({ block: "start" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, hash, deep, slot, mounted, expanded, state.settingsHandledTarget]);
  useVoiceActions([
    {
      phrases: [
        "show advanced",
        "show advanced settings",
        "expand advanced",
        "expand advanced settings",
        "open advanced settings",
      ],
      run: () => reveal(true),
    },
    {
      phrases: [
        "hide advanced",
        "hide advanced settings",
        "collapse advanced",
        "collapse advanced settings",
        "close advanced settings",
      ],
      run: () => reveal(false),
    },
  ]);
  return (
    <EmbeddedSettings.Provider value={true}>
      <Visible.Provider value={expanded}>
        <AdvancedSlot.Provider value={mounted ? slot : null}>
          <div ref={body} className="orbit-category flex flex-col gap-5">
            {children}
            <div className="border-t border-border/60">
              <button
                ref={trigger}
                type="button"
                id="category-advanced"
                aria-expanded={expanded}
                aria-controls="category-advanced-content"
                className="flex w-full min-h-11 gap-2 items-center rounded-lg text-sm font-medium focus-visible:outline-ring"
                onClick={() => reveal(!expanded)}
              >
                <ChevronRight className={expanded ? "rotate-90 size-4" : "size-4"} aria-hidden />{" "}
                Advanced
              </button>
              <div id="category-advanced-content" hidden={!expanded}>
                <div ref={setSlot} className="flex flex-col gap-5" />
              </div>
            </div>
          </div>
        </AdvancedSlot.Provider>
      </Visible.Provider>
    </EmbeddedSettings.Provider>
  );
}
