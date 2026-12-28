import * as Schema from "effect/Schema";
import {
  ArrowLeft,
  ArrowRight,
  ChevronsUpDown,
  PanelLeftClose,
  Pin,
  PinOff,
  Search,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { navigateGroup } from "../../lib/groupNavigation";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { shiftId } from "./railOrder";
import "./shortcuts.css";

export type ShortcutPage = {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  badge?: string | null;
  reason?: string;
};

const defaults: readonly string[] = ["chats", "inbox", "agents"];
const webDefaults: readonly string[] = ["chats", "work", "agents"];
const shortcutSchema = Schema.Array(Schema.String);

export function SidebarShortcuts({
  pages,
  home,
  onOpen,
  onCollapse,
}: {
  pages: readonly ShortcutPage[];
  home: ReactNode;
  onOpen: (id: string) => void;
  onCollapse: () => void;
}) {
  const startingPages = pages.some((p) => p.id === "inbox") ? defaults : webDefaults;
  const [stored, save] = useLocalStorage(
    "orbit.sidebar.shortcuts.v1",
    startingPages,
    shortcutSchema,
  );
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const current = pages.find((p) => p.active);
  const byId = new Map(pages.map((p) => [p.id, p]));
  const favorites = [...new Set(stored)].filter((id) => byId.has(id)).slice(0, defaults.length);
  const term = query.trim().toLowerCase();
  const visible = pages.filter((p) => p.label.toLowerCase().includes(term) || p.id.includes(term));
  const hiddenUpdates = pages
    .filter((p) => p.badge && !favorites.includes(p.id))
    .map((p) => p.label + " · " + p.badge + " " + (p.reason ?? "waiting"));
  const label = current?.label ?? "Orbit";
  const visit = (id: string) => {
    setOpen(false);
    onOpen(id);
  };
  const move = (id: string, direction: 1 | -1) => save(shiftId(favorites, id, direction));
  const target =
    favorites.length === defaults.length ? byId.get(favorites[favorites.length - 1]!) : undefined;
  function shortcut(p: ShortcutPage, inPicker = false) {
    const title = p.label + (p.badge ? " · " + p.badge + " " + (p.reason ?? "waiting") : "");
    return (
      <button
        type="button"
        key={p.id}
        title={title}
        aria-label={title}
        data-destination={p.id}
        data-chat-navigation={!inPicker && p.id === "chats" ? "" : undefined}
        aria-current={p.active ? "page" : undefined}
        onClick={() => visit(p.id)}
        onKeyDown={(event) => {
          if (event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.preventDefault();
            move(p.id, event.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      >
        <p.icon aria-hidden />
        <span>{p.label}</span>
        {p.badge && <b aria-hidden>{p.badge}</b>}
      </button>
    );
  }
  return (
    <nav
      className="orbit-shortcuts"
      aria-label="Main"
      onKeyDown={(event) => {
        if (event.currentTarget.contains(event.target as Node)) navigateGroup(event);
      }}
    >
      <div className="orbit-shortcuts-head">
        {home}
        <Popover
          open={open}
          onOpenChange={(value) => {
            setOpen(value);
            search("");
          }}
        >
          <PopoverTrigger
            className="orbit-switch-page"
            aria-label={
              "Switch page · " +
              label +
              (hiddenUpdates.length ? " · " + hiddenUpdates.join(", ") : "")
            }
            title={hiddenUpdates.join(", ") || "Switch page"}
          >
            <span>{label}</span>
            <ChevronsUpDown aria-hidden />
            {!!hiddenUpdates.length && <i aria-hidden />}
          </PopoverTrigger>
          <PopoverPopup
            className="orbit-page-picker"
            aria-label="Switch page"
            initialFocus={input}
            align="start"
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
                const index = favorites.indexOf(page.id);
                const pinned = index >= 0;
                const title = pinned
                  ? "Unpin " + page.label
                  : target
                    ? "Replace " + target.label + " with " + page.label
                    : "Pin " + page.label;
                const Icon = pinned ? PinOff : Pin;
                return (
                  <div className="orbit-picker-row" key={page.id}>
                    {shortcut(page, true)}
                    {pinned && favorites.length > 1 && (
                      <>
                        <button
                          type="button"
                          title="Move left"
                          aria-label={"Move " + page.label + " left"}
                          disabled={index === 0}
                          onClick={() => move(page.id, -1)}
                        >
                          <ArrowLeft />
                        </button>
                        <button
                          type="button"
                          title="Move right"
                          aria-label={"Move " + page.label + " right"}
                          disabled={index === favorites.length - 1}
                          onClick={() => move(page.id, 1)}
                        >
                          <ArrowRight />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      title={title}
                      aria-label={title}
                      data-pinned={pinned}
                      onClick={() =>
                        save(
                          pinned
                            ? favorites.filter((id) => id !== page.id)
                            : [...favorites.slice(0, defaults.length - 1), page.id],
                        )
                      }
                    >
                      <Icon />
                    </button>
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
              <span>{target ? "New pins replace " + target.label : "Pin up to three pages"}</span>
              <button type="button" onClick={() => save(startingPages)}>
                Reset shortcuts
              </button>
            </div>
          </PopoverPopup>
        </Popover>
        <button
          type="button"
          className="orbit-fold"
          data-testid="rail-back"
          aria-label="Collapse sidebar"
          title="Collapse sidebar"
          onClick={onCollapse}
        >
          <PanelLeftClose aria-hidden />
        </button>
      </div>
      {favorites.length > 0 && (
        <div className="orbit-shortcut-row" role="group" aria-label="Pinned shortcuts">
          {favorites.map((id) => shortcut(byId.get(id)!))}
        </div>
      )}
    </nav>
  );
}
