import {VisibilityRecord} from "./components/usage/Wrapped";
import { LimitRecorder } from "./components/usage/LimitForecast";
import { StudioPreferences } from "./components/settings/StudioAppearance";
import "./orbit/studio.css";
import { ProviderReleases } from "./components/ProviderReleases";
import { desktopAppearance, macDesktop } from "./lib/macDefaults";
import { OrbitSky } from "./background/OrbitSky";
import { RouterProvider } from "@tanstack/react-router";

import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { useLayoutEffect } from "react";
import { useCompact, useAmbient } from "./orbit/prefs/readingMode";
import { EmptyChatBackdrop } from "./synara/EmptyChatBackdrop";
import { useClientSettings } from "./hooks/useSettings";
import { BackgroundImage } from "./background/BackgroundImage";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";
import { WindowTitleStripHost } from "./components/WindowTitleStrip";
import { I18nProvider } from "./i18n/I18nProvider";
import { isMiniPath } from "./orbit/mini/miniLogic";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

function MainWindowBackground() {
  const useDefaultBackground = useClientSettings((s) => s.backgroundImage === null);
  const ambient = useAmbient(!useDefaultBackground);
  const compact = useCompact();
  useLayoutEffect(() => {
    if (desktopAppearance) document.documentElement.dataset.orbitMac = "";
    document.documentElement.dataset.orbitDensity = compact ? "compact" : "comfortable";
    return () => { delete document.documentElement.dataset.orbitDensity; delete document.documentElement.dataset.orbitMac; };
  }, [compact]);
  if (!ambient) return null;
  return (
    <>
      {useDefaultBackground && (desktopAppearance ? <OrbitSky /> : <EmptyChatBackdrop style="temple" />)}
      <BackgroundImage />
    </>
  );
}

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({ router }: { readonly router: AppRouter }) {
  // ADR-107. The mini bar window has a solid body and needs none of the main window's layers.
  const isMini = isMiniPath(window.location.pathname);
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        {isMini ? null : <MainWindowBackground />}
        {isMini ? null : <WindowTitleStripHost />}
        {!isMini && (window as Window & {__orbitPreview?:boolean}).__orbitPreview && <div className="pointer-events-none fixed top-1 left-1/2 -translate-x-1/2 z-[100] rounded-lg bg-background text-xs text-[var(--bt-accent)] px-3 py-1">Preview · Temporary profile</div>}
        {desktopAppearance && !isMini ? (
          <StudioPreferences>
            {macDesktop && <VisibilityRecord/>}
            {macDesktop && <LimitRecorder />}
            <RouterProvider router={router} />
          </StudioPreferences>
        ) : <RouterProvider router={router} />}
        {macDesktop && !isMini && <ProviderReleases router={router} />}
        {isMini ? null : <ElectronBrowserHost />}
        {isMini ? null : <QuitHoldOverlay />}
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
