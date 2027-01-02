import { macDesktop } from "../lib/macDefaults";
import "../components/settings/category.css";
import "../sky/library.css";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";
import { Activity, useState, type ReactNode } from "react";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { ArrowLeftIcon, RotateCcwIcon } from "lucide-react";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../components/ui/menu";
import { Button } from "../components/ui/button";
import { useSettingsRestore } from "../components/settings/SettingsPanels";

import { AppRouteModal, AppRouteModalClose } from "../components/AppRouteModal";
import { SettingsBreadcrumb } from "../components/settings/SettingsBreadcrumb";
import { SettingsSidebarNav } from "../components/settings/SettingsSidebarNav";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { useEnvironments } from "../state/environments";
import { SettingsScopeNotice } from "../components/settings/SettingsScopeNotice";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../components/settings/SettingsScopeSentence";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import {
  retainSettingsScope,
  validateSettingsRouteSearch,
} from "../components/settings/settingsScopeNavigation";
import { useSettingsPageKey } from "../components/settings/settingsSections";
import { CategoryLayout } from "../components/settings/CategoryLayout";
import {
  getSettingsSearchTargetScope,
  getThreadAutoSettlementSearchAvailability,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
} from "../components/settings/settingsSearch";

function RestoreDeviceDefaultsButton({ onRestored }: { onRestored: () => void }) {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(onRestored);
  if (macDesktop) return (
    <Menu>
      <MenuTrigger render={<Button size="orbit" variant="ghost" aria-label="More general settings" />}>More</MenuTrigger>
      <MenuPopup align="end">
        <MenuItem disabled={!changedSettingLabels.length} onClick={() => void restoreDefaults()}>
          <RotateCcwIcon className="size-4" /> Restore device defaults
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
  return (
    <Button
      size="orbit"
      variant="ghost"
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      <RotateCcwIcon className="mx-1 size-3.5" />
      <span className="max-sm:sr-only">Restore device defaults</span>
    </Button>
  );
}

function SettingsScopeBoundary({ pageKey, children }: { pageKey: string; children: ReactNode }) {
  const { scope, connectedEnvironments } = useSettingsScope();
  const { environments } = useEnvironments();
  const hash = useLocation({ select: (location) => location.hash });
  const searchTarget = getSettingsSearchTargetScope(hash);
  const autoSettlementAvailability = searchTarget?.requiresThreadAutoSettlement
    ? getThreadAutoSettlementSearchAvailability(environments, scope)
    : null;
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    autoSettlementAvailability &&
    !autoSettlementAvailability.isTargetAvailable
  ) {
    return (
      <SettingsScopeNotice
        target="environment"
        targetId={hash}
        eligibleEnvironmentIds={autoSettlementAvailability.eligibleEnvironmentIds}
      >
        {autoSettlementAvailability.eligibleEnvironmentIds.length > 0
          ? `${searchTarget.title} requires a supporting environment. Choose one to continue.`
          : `${searchTarget.title} requires a supporting environment. Connect or update an environment to continue.`}
      </SettingsScopeNotice>
    );
  }
  if (
    scope.kind !== "unavailable" &&
    searchTarget &&
    !isSettingsSearchScopeAvailable(searchTarget.scope, scope.kind)
  ) {
    const target =
      searchTarget.scope === "environment" ||
      searchTarget.scope === "project" ||
      searchTarget.scope === "checkout"
        ? searchTarget.scope
        : "all";
    return (
      <SettingsScopeNotice target={target} targetId={hash}>
        {`${searchTarget.title} is not available for the selected target. Choose its owning scope to continue.`}
      </SettingsScopeNotice>
    );
  }
  if (SETTINGS_DEVICE_ONLY_PATHS.has(pageKey) || pageKey === "/settings/projects") {
    return children;
  }
  if (scope.kind === "unavailable")
    return (
      <SettingsPageContainer>
        <p className="text-[length:var(--orbit-text-body)] leading-snug text-muted-foreground">
          {scope.message}
        </p>
      </SettingsPageContainer>
    );
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-[length:var(--orbit-text-body)] leading-snug text-muted-foreground">
          Reconnect {scope.label} to change its settings.
        </p>
      </SettingsPageContainer>
    );
  }
  return children;
}

function SettingsContentLayout() {
  const navigate = Route.useNavigate();
  const compact = useMediaQuery("max-md");
  const contentArea = workspaceAreaProps("settings", 1, "Settings content");
  const location = useLocation();
  const list = compact && location.state.settingsList === true && !location.hash;
  const showCategories = () =>
    void navigate({
      search: true,
      hash: "",
      state: { settingsList: true },
      replace: true,
      resetScroll: false,
    });
  const { search, environment } = useSettingsScope();
  const pageKey = useSettingsPageKey();
  const contentScopeKey =
    pageKey === "/settings/diagnostics" ||
    (pageKey === "/settings/maintenance" && location.search.tab === "diagnostics") ||
    pageKey === "/settings/providers"
      ? environment?.environmentId
      : JSON.stringify(search);
  const [restoreSignal, setRestoreSignal] = useState(0);

  return (
    <AppRouteModal label="Settings">
      <div className="relative flex min-h-0 flex-1">
        <SettingsSidebarNav pathname={location.pathname} list={list} />
        <Activity mode={list ? "hidden" : "visible"}>
          <div {...contentArea} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="settings-head flex shrink-0 items-center gap-3 ps-5 pe-3">
              {compact && (
                <button
                  type="button"
                  aria-label="Back to Settings"
                  className="grid size-11 shrink-0 place-items-center"
                  onClick={showCategories}
                >
                  <ArrowLeftIcon className="size-4" />
                </button>
              )}
              <SettingsBreadcrumb pathname={location.pathname} />
              {macDesktop && !compact && SETTINGS_DEVICE_ONLY_PATHS.has(pageKey) && pageKey!=="/settings/access" && pageKey!=="/settings/connections" &&
                <span className="text-xs text-muted-foreground">This Mac</span>}
              <div className="ms-auto flex shrink-0 items-center gap-1">
                {pageKey === "/settings/general" ? (
                  <RestoreDeviceDefaultsButton
                    onRestored={() => setRestoreSignal((value) => value + 1)}
                  />
                ) : null}
                <AppRouteModalClose />
              </div>
            </header>
            <div
              key={`${contentScopeKey}:${restoreSignal}`}
              className="min-h-0 flex flex-1 flex-col"
            >
              <SettingsScopeBoundary pageKey={pageKey}>
                {location.pathname === "/settings/open-source-licenses" ? (
                  <Outlet />
                ) : (
                  <SettingsPageContainer key={macDesktop ? location.pathname : undefined} className="orbit-settings-content">
                    <CategoryLayout key={location.pathname}>
                      <Outlet />
                    </CategoryLayout>
                  </SettingsPageContainer>
                )}
              </SettingsScopeBoundary>
            </div>
          </div>
        </Activity>
      </div>
    </AppRouteModal>
  );
}

function SettingsRouteLayout() {
  const rawSearch = Route.useSearch();
  const navigate = Route.useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const pageKey = useSettingsPageKey();
  const diagnostics = pageKey === "/settings/diagnostics";
  return (
    <SettingsScopeProvider
      search={diagnostics ? { machine: rawSearch.machine } : rawSearch}
      singleEnvironment={
        pageKey === "/settings/providers" ||
        pageKey === "/settings/secrets" ||
        pageKey === "/settings/about" ||
        pageKey === "/settings/maintenance" ||
        diagnostics
      }
      deviceOnly={SETTINGS_DEVICE_ONLY_PATHS.has(pageKey)}
      onChange={(next) => {
        // Send every axis so retain middleware recognizes "all" as an explicit target.
        void navigate({
          to: pathname,
          search: (previous) => ({
            project: next.project,
            machine: next.machine,
            checkout: next.checkout,
            tab: previous.tab,
          }),
          hash: "",
          resetScroll: false,
        });
      }}
    >
      <SettingsContentLayout />
    </SettingsScopeProvider>
  );
}

/** Settings opens for all projects. The choice stays only while you move inside Settings, because other pages (Git, a bot) carry a project of their own in the address. */
const keepScopeInsideSettings: typeof retainSettingsScope = (args) =>
  window.location.pathname.startsWith("/settings") ? retainSettingsScope(args) : args.next(args.search);

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: validateSettingsRouteSearch,
  search: { middlewares: [keepScopeInsideSettings] },
  beforeLoad: async ({ location }) => {
    if (location.pathname === "/settings") {
      throw redirect({ to: "/settings/general", state: { settingsList: true }, replace: true });
    }
    const { tab } = location.search as { tab?: string };
    const moved = movedSettingsPath(location.pathname, location.hash, tab);
    if (moved) {
      throw redirect({
        to: moved.to,
        search: (previous) => ({ ...previous, tab: moved.tab }),
        hash: true,
        replace: true,
      });
    }
  },
  component: SettingsRouteLayout,
});
