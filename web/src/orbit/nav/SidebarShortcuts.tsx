import { SidebarStagePill } from "../../components/sidebar/SidebarChrome";
import { Link } from "@tanstack/react-router";
import { LiquidFrame } from "../../motion/OrbitMotion";
import { OrbitAppIcon } from "../../components/OrbitAppIcon";
import { macDesktop } from "../../lib/macDefaults";
import { ArrowUp, ArrowDown, PanelLeftClose, Search, Pin, PinOff, type LucideIcon } from "lucide-react";
import { useSidebar } from "../../components/ui/sidebar";
import { useRef, useState } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import "./shortcuts.css";

export type ShortcutPage = {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  badge?: string | null;
  reason?: string;
};

export function SidebarShortcuts({
  pages,
  onOpen,
  pinned,
  customizable,
  toggle,
  move,
  reset,
}: {
  pages: readonly ShortcutPage[];
  onOpen: (id: string) => void;
  pinned: readonly string[];
  customizable: readonly string[];
  toggle: (id: string) => void;
  move: (id: string, direction: 1 | -1) => void;
  reset: () => void;
}) {
  const sidebar = useSidebar();
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const home = useRef<HTMLAnchorElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim().toLowerCase();
  const visible = pages.filter((p) => p.label.toLowerCase().includes(term) || p.id.includes(term));
  const updates = pages
    .filter((p) => p.badge && customizable.includes(p.id) && !pinned.includes(p.id))
    .map((p) => p.label + " · " + p.badge);
  const label = ["Find a page or edit pins", ...updates].join(" · ");
  const visit = (id: string) => {
    setOpen(false);
    onOpen(id);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        search("");
      }}
    >
      <Link
        ref={home}
        to="/orbit/dashboard"
        aria-label="Orbit home"
        data-testid="orbit-logo"
        aria-haspopup={macDesktop ? "dialog" : undefined}
        aria-expanded={macDesktop ? open : undefined}
        aria-keyshortcuts={macDesktop ? "Shift+F10" : undefined}
        title={
          macDesktop
            ? "Home · Right-click or press ⇧F10 to find pages and edit pins" +
              (updates.length ? " · " + updates.join(" · ") : "")
            : "Home"
        }
        className="orbit-brand"
        onContextMenu={(event) => {
          if (!macDesktop) return;
          event.preventDefault();
          search("");
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (
            !macDesktop ||
            !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          )
            return;
          event.preventDefault();
          search("");
          setOpen(true);
        }}
      >
        <span className="relative grid size-8 shrink-0 place-items-center" data-orbit-mark="">
          <OrbitAppIcon className="size-6 rounded-lg" />
          <LiquidFrame />
        </span>
        <span className="orbit-brand-name" style={{ marginLeft: "2ch" }}>Orbit <SidebarStagePill /></span>
        {macDesktop && !!updates.length && <i aria-hidden />}
      </Link>
      {sidebar.open && (
        <button type="button" className="orbit-hide-panel" aria-label="Hide panel" title="Hide panel"
          onClick={() => sidebar.setOpen(false)}>
          <PanelLeftClose size={16} aria-hidden />
        </button>
      )}
      <PopoverPopup
        {...(macDesktop ? { anchor: home, finalFocus: home } : {})}
        className="orbit-page-picker"
        aria-label="Switch page"
        initialFocus={input}
        align="start"
        side="right"
        width="md"
        padding="none"
      >
        <label className="orbit-picker-search">
          <Search aria-hidden />
          <input
            ref={input}
            value={query}
            type="search"
            placeholder="Find a page"
            aria-label="Find a page"
            onChange={(event) => search(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && visible[0]) {
                event.preventDefault();
                visit(visible[0].id);
              }
              if (event.key === "ArrowDown") {
                event.preventDefault();
                event.currentTarget
                  .closest(".orbit-page-picker")
                  ?.querySelector<HTMLButtonElement>("[data-destination]")
                  ?.focus();
              }
            }}
          />
        </label>
        <div
          className="orbit-picker-list"
          onKeyDown={(event) => {
            if (event.altKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-destination]"),
            );
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            if (index < 0) return;
            event.preventDefault();
            (items[index + (event.key === "ArrowDown" ? 1 : -1)] ?? input.current)?.focus();
          }}
        >
          {visible.map((page) => {
            const index = pinned.indexOf(page.id);
            const isPinned = index >= 0;
            const title = (isPinned ? "Unpin " : "Pin ") + page.label;
            const Icon = isPinned ? PinOff : Pin;
            return (
              <div className="orbit-picker-row" key={page.id}>
                <button
                  type="button"
                  data-destination={page.id}
                  aria-current={page.active ? "page" : undefined}
                  onClick={() => visit(page.id)}
                >
                  <page.icon aria-hidden />
                  <span>{page.label}</span>
                  {page.badge && <b>{page.badge}</b>}
                </button>
                {isPinned && pinned.length > 1 && (
                  <>
                    <button
                      type="button"
                      title="Move up"
                      aria-label={"Move " + page.label + " up"}
                      disabled={index === 0}
                      onClick={() => move(page.id, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      type="button"
                      title="Move down"
                      aria-label={"Move " + page.label + " down"}
                      disabled={index === pinned.length - 1}
                      onClick={() => move(page.id, 1)}
                    >
                      <ArrowDown />
                    </button>
                  </>
                )}
                {customizable.includes(page.id) && (
                  <button
                    type="button"
                    title={title}
                    aria-label={title}
                    data-pinned={isPinned}
                    onClick={() => toggle(page.id)}
                  >
                    <Icon />
                  </button>
                )}
              </div>
            );
          })}
          {!visible.length && (
            <p role="status" className="px-2 py-3 text-xs text-muted-foreground">
              No matching pages
            </p>
          )}
        </div>
        <div className="orbit-picker-foot">
          <span>Pin pages to the sidebar</span>
          <button type="button" onClick={reset}>
            Reset pins
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
