import { useVoiceActions, useVoiceTarget } from "../../orbit/voice/voiceActions";
import { PANEL_ROW_HEIGHT, SEARCH_FIELD } from "../../synara/panelStyles";
import { SidebarPanelTitle } from "../../synara/SidebarPanelTitle";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  BotIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MicIcon,
  PaletteIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { resolveEventKeys } from "@orbit/shared/keybindings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarInput,
} from "../ui/sidebar";
import { macDesktop } from "../../lib/macDefaults";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  searchSettings,
  revealSettingsSearchTarget,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { resolveSettingsTab } from "./settingsSections";
import { SettingsBack, AppRouteModalClose } from "../AppRouteModal";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";

const OrbitConnectSidebarSignIn = lazy(() =>
  import("../clerk/OrbitConnectSidebarSignIn").then((module) => ({
    default: module.OrbitConnectSidebarSignIn,
  })),
);
const OrbitConnectSidebarAvatar = lazy(() =>
  import("../clerk/OrbitConnectSidebarSignIn").then((module) => ({
    default: module.OrbitConnectSidebarAvatar,
  })),
);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/projects": GitBranchIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/providers": BotIcon,
  "/settings/browser": GlobeIcon,
  "/settings/connections": ServerIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/about": InfoIcon,
};

// Detail pages without a nav entry highlight the page that links to them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/open-source-licenses": "/settings/about",
};

// Attached only to the highlighted result, so it runs whenever the highlight lands on a row.
function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="size-4 shrink-0 text-(--sidebar-icon-color)" />;
}

export function SettingsSidebarNav({
  pathname,
  list = false,
}: {
  pathname: string;
  list?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0, gt("Settings sections"));
  const navigate = useNavigate();
  const currentHash = useLocation({ select: (location) => location.hash });
  const currentTab = useLocation({ select: (location) => location.search.tab });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // Below md the nav is an icon rail; searching expands it over the page.
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems, m);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setActiveResultIndex(maxResultIndex);
  }

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      setCompactSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // oxlint-disable-next-line orbit/no-unreasoned-state-sync -- focuses the search input DOM node after the compact search opens
  useEffect(() => {
    if (compactSearchOpen) searchInputRef.current?.focus();
  }, [compactSearchOpen]);

  const handleSectionClick = (to: SettingsPath) => {
    setCompactSearchOpen(false);
    void navigate({
      to,
      state: { settingsList: false },
      hash: "",
      replace: false,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setActiveResultIndex(0);
  };
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    setCompactSearchOpen(false);
    if (macDesktop) clearSearch();
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (
      pathname === item.to &&
      resolveSettingsTab(item.to, item.tab) === resolveSettingsTab(pathname, currentTab) &&
      currentHash.replace(/^#/, "") === targetId
    ) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      search: (previous) => ({ ...previous, tab: item.tab }),
      hash: targetId,
      replace: false,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  useVoiceTarget(isSearching ? JSON.stringify([query, results.map((item) => item.id)]) : null);
  const describeResults = (items: typeof results) =>
    items
      .slice(0, 8)
      .map((item, i) => i + 1 + ". " + m(item.title) + ", " + m(SETTINGS_SECTION_LABELS[item.to]))
      .join(". ") || "No matching settings.";
  useVoiceActions([
    {
      phrases: ["search settings"],
      prefix: "search settings",
      run: (value) => {
        const term = value.trim().replace(/[.!?]+$/, "");
        if (!term) return "Say search settings followed by a topic.";
        setQuery(term);
        setActiveResultIndex(0);
        setCompactSearchOpen(true);
        return describeResults(searchSettings(term, searchableItems, m));
      },
    },
    ...(isSearching
      ? [
          { phrases: ["read setting results"], run: () => describeResults(results) },
          {
            phrases: ["clear settings search"],
            run: () => {
              clearSearch();
              setCompactSearchOpen(false);
              return "Search cleared.";
            },
          },
          ...results.slice(0, 8).map((item, i) => ({
            phrases: ["open setting " + (i + 1)],
            run: () => {
              handleSearchResultClick(item);
              return m(item.title);
            },
          })),
        ]
      : []),
  ]);
  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      event.key === "Escape" &&
      !isSearching &&
      compactSearchOpen &&
      !list &&
      window.matchMedia("(max-width: 767px)").matches
    ) {
      event.preventDefault();
      event.stopPropagation();
      setCompactSearchOpen(false);
      return;
    }
    if (event.key === "Escape" && isSearching) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  return (
    <nav
      {...navArea}
      role="navigation"
      className={cn(
        "flex w-[200px] shrink-0 flex-col border-e bg-sidebar [@media(prefers-reduced-transparency:reduce)]:bg-sidebar text-sidebar-foreground max-md:w-full",
        !list && !compactSearchOpen && "max-md:hidden",
        !list &&
          compactSearchOpen &&
          "max-md:absolute max-md:inset-y-0 max-md:start-0 max-md:z-10 max-md:w-full",
      )}
    >
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup>
          <div className="flex items-center justify-between">
            <SidebarPanelTitle title={gt("Settings")} />
            <div className="md:hidden">
              <AppRouteModalClose />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <div className={SEARCH_FIELD} data-studio-search="">
              <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
              {/* Native search inputs clear on Escape even during IME composition. */}
              <SidebarInput
                ref={searchInputRef}
                nativeInput
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setActiveResultIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                onFocus={() => setCompactSearchOpen(true)}
                onBlur={() => {
                  if (!isSearching) setCompactSearchOpen(false);
                }}
                placeholder={gt("Search")}
                aria-label={gt("Search settings")}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isSearching && hasResults}
                aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
                aria-activedescendant={
                  isSearching && results[activeResultIndex]
                    ? `settings-search-result-${results[activeResultIndex].id}`
                    : undefined
                }
                className="min-w-0 flex-1"
              />
              {isSearching ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt("Clear settings search")}
                  onClick={() => {
                    clearSearch();
                    searchInputRef.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : (
                <Kbd>/</Kbd>
              )}
            </div>
            {isSearching && results.length === 0 ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-[length:var(--orbit-text-caption)] text-sidebar-muted-foreground"
              >
                <T>No settings found</T>
              </p>
            ) : null}
            {isSearching && hasResults ? (
              <div className="flex items-center justify-between px-2 pt-0.5 text-[length:var(--orbit-text-caption)] text-sidebar-muted-foreground/75">
                <span>
                  {results.length} {results.length === 1 ? gt("result") : gt("results")}
                </span>
                <span>{gt("Esc to clear")}</span>
              </div>
            ) : null}
            {isSearching ? (
              <SidebarMenu
                id={hasResults ? "settings-search-results" : undefined}
                role={hasResults ? "listbox" : undefined}
                aria-label={hasResults ? gt("Settings search results") : undefined}
              >
                {results.map((item, index) => (
                  <SidebarMenuItem
                    key={item.id}
                    role="presentation"
                    ref={index === activeResultIndex ? scrollResultIntoView : undefined}
                  >
                    <SidebarMenuButton
                      data-speech-action="local"
                      id={`settings-search-result-${item.id}`}
                      role="option"
                      aria-selected={index === activeResultIndex}
                      tabIndex={-1}
                      size="sm"
                      isActive={index === activeResultIndex}
                      className="h-auto min-h-10 items-start py-1.5"
                      onMouseMove={() => setActiveResultIndex(index)}
                      onClick={() => handleSearchResultClick(item)}
                    >
                      <SettingsSectionIcon to={item.to} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[length:var(--orbit-text-reading)] font-medium text-sidebar-foreground">
                          {index + 1} · {m(item.title)}
                        </span>
                        <span className="mt-0.5 inline-block max-w-full truncate rounded bg-sidebar-accent/70 px-1.5 py-px text-[length:var(--orbit-text-caption)] font-medium text-sidebar-muted-foreground">
                          {m(SETTINGS_SECTION_LABELS[item.to])}
                        </span>
                      </span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            ) : (
              <div className="flex flex-col gap-3">
                <div onKeyDown={handleSettingsSectionKeyDown} className="flex flex-col gap-2.5">
                  {SETTINGS_NAV_GROUPS.map((group, index) => (
                    <div key={group.heading} className="flex flex-col gap-0.5">
                      <h3
                        id={`settings-nav-group-${index}`}
                        className={cn(
                          "px-2 py-0.5 text-[length:var(--orbit-text-caption)] font-medium text-muted-foreground",
                          group.headingHidden && "sr-only",
                        )}
                      >
                        {m(group.heading)}
                      </h3>
                      {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
                      <div role="group" aria-labelledby={`settings-nav-group-${index}`}>
                        <SidebarMenu>
                          {group.paths.map((to) => {
                            const Icon = SETTINGS_SECTION_ICONS[to];
                            const isActive = activePath === to || activePath.startsWith(`${to}/`);
                            return (
                              <SidebarMenuItem key={to}>
                                <SidebarMenuButton
                                  className={cn(
                                    PANEL_ROW_HEIGHT,
                                    "rounded-lg px-2.5 py-(--app-density-row-padding-y) text-[length:var(--orbit-text-body)] font-normal max-md:min-h-[44px] aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary",
                                  )}
                                  data-speech-action="local"
                                  data-settings-section={to}
                                  aria-current={isActive ? "page" : undefined}
                                  isActive={isActive}
                                  onClick={() => handleSectionClick(to)}
                                >
                                  <Icon />
                                  <span className="truncate">{m(SETTINGS_SECTION_LABELS[to])}</span>
                                </SidebarMenuButton>
                              </SidebarMenuItem>
                            );
                          })}
                        </SidebarMenu>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
      {macDesktop && <div className="hidden md:block border-t p-3">
      <SettingsBack />
      </div>}
      {/* Account sign-in and avatar need the hosted service (ADR-021). */}
      {hasCloudPublicConfig() ? (
        <SidebarFooter className="max-md:hidden">
          <Suspense fallback={null}>
            <OrbitConnectSidebarSignIn />
          </Suspense>
          <Suspense fallback={null}>
            <OrbitConnectSidebarAvatar />
          </Suspense>
        </SidebarFooter>
      ) : null}
    </nav>
  );
}
