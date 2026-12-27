import { useAtomValue } from "@effect/atom-react";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
} from "@orbit/contracts";
import { resolveServerBackgroundActivitySettings } from "@orbit/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import { useEffect, useEffectEvent, useRef } from "react";
import { useEnvironmentSettings } from "../hooks/useSettings";
import type { AppRouter } from "../router";
import { usePrimaryEnvironment } from "../state/environments";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  canOneClickUpdateProviderCandidate,
  collectProviderUpdateCandidates,
  getProviderUpdateRunToastView,
  isProviderUpdateActive,
} from "./ProviderUpdateLaunchNotification.logic";
import {
  recentModelsAtom,
  loadReleaseHistory,
  recordModels,
  releaseInterval,
} from "./ProviderReleases.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

export function ProviderReleases({ router }: { router: AppRouter }) {
  const primary = usePrimaryEnvironment();
  if (!primary || primary.connection.phase !== "connected") return null;
  return (
    <WatchProviders
      key={primary.environmentId}
      id={primary.environmentId}
      label={primary.label}
      settings={() => void router.navigate({ to: "/settings/providers" })}
    />
  );
}

async function withCleanup(run: () => Promise<void>, cleanup: () => void) {
  try {
    await run();
  } finally {
    cleanup();
  }
}

function WatchProviders({
  id,
  label,
  settings,
}: {
  id: EnvironmentId;
  label: string;
  settings: () => void;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(id));
  const allowed = useEnvironmentScope(id, AuthProvidersManageScope);
  const enabled = useEnvironmentSettings(id, (s) => s.enableProviderUpdateChecks);
  const interval = useEnvironmentSettings(id, (s) =>
    Duration.toMillis(resolveServerBackgroundActivitySettings(s).providerHealthRefreshInterval),
  );
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const update = useAtomCommand(serverEnvironment.updateProvider, { reportFailure: false });
  const updating = useRef(new Set<string>());
  const history = useRef<Map<string, number> | null>(null);
  const checking = useRef(false);
  const hasProviders = providers.some((p) => p.enabled);

  const check = useEffectEvent(async () => {
    if (
      checking.current ||
      document.hidden ||
      !navigator.onLine ||
      providers.some(isProviderUpdateActive)
    )
      return;

    checking.current = true;
    await withCleanup(async () => {
      await refresh({ environmentId: id, input: { refreshModels: true, omitProviders: true } });
    }, () => {
      checking.current = false;
    });
  });

  useEffect(() => {
    if (!allowed || !enabled || !interval || !hasProviders) return;
    let next = 0;
    const run = () => {
      if (document.hidden || !navigator.onLine || Date.now() < next) return;
      next = Date.now() + Math.max(releaseInterval, interval);
      void check();
    };
    const first = window.setTimeout(run, 5000);
    const timer = window.setInterval(run, Math.max(releaseInterval, interval) + 5000);
    document.addEventListener("visibilitychange", run);
    window.addEventListener("online", run);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("online", run);
    };
  }, [enabled, allowed, interval, hasProviders]);

  useEffect(() => {
    if (!enabled) return;
    const key = "orbit.provider-releases.v1." + id;
    const seen = history.current ?? loadReleaseHistory(key);
    history.current = seen;
    const size = seen.size;
    const { added, badges } = recordModels(seen, providers, Date.now());
    const recent = recentModelsAtom(id);
    const previous = appAtomRegistry.get(recent);
    if (previous.size !== badges.size || [...badges].some((key) => !previous.has(key))) {
      appAtomRegistry.set(recent, badges);
    }
    if (added.length) {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: added.length === 1 ? "New model available" : "New models available",
          description:
            added.slice(0, 3).join(", ") +
            (added.length > 3 ? " and " + (added.length - 3) + " more" : ""),
          timeout: 10000,
          actionProps: { children: "Models", onClick: settings },
        }),
      );
    }
    if (allowed)
      for (const candidate of collectProviderUpdateCandidates(providers)) {
        if (!candidate.installed || isProviderUpdateActive(candidate)) continue;
        const { instanceId, driver, versionAdvisory } = candidate;
        const version = versionAdvisory.latestVersion;
        const notice = JSON.stringify(["version", instanceId, driver, version]);
        if (seen.has(notice)) continue;
        seen.set(notice, Date.now());
        const name = candidate.displayName || PROVIDER_DISPLAY_NAMES[driver] || driver;
        const install = async () => {
          if (updating.current.has(instanceId)) return;
          const list = appAtomRegistry.get(providersIgnoringCheckedAtAtom(id));
          const current = collectProviderUpdateCandidates(list).find(
            (p) => p.instanceId === instanceId,
          );
          if (
            !current ||
            current.driver !== driver ||
            current.versionAdvisory.latestVersion !== version ||
            !canOneClickUpdateProviderCandidate(current, list)
          )
            return settings();
          updating.current.add(instanceId);
          const progress = toastManager.add({
            type: "loading",
            title: "Updating " + name,
            timeout: 0,
          });
          await withCleanup(async () => {
            const result = await update({
              environmentId: id,
              input: { provider: driver, instanceId },
            });
            const view = getProviderUpdateRunToastView([
              { environmentId: id, machineLabel: label, driver, instanceId, result },
            ]);
            if (view) toastManager.add(stackedThreadToast(view));
          }, () => {
            toastManager.close(progress);
            updating.current.delete(instanceId);
          });
        };
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: "Update available",
            description:
              name +
              " · " +
              (versionAdvisory.currentVersion ?? candidate.version ?? "installed") +
              " → " +
              version,
            timeout: 18000,
            actionProps: canOneClickUpdateProviderCandidate(candidate, providers)
              ? { children: "Update " + name, onClick: () => void install() }
              : { children: "Models", onClick: settings },
          }),
        );
      }
    if (seen.size !== size) {
      try {
        localStorage.setItem(key, JSON.stringify([...seen]));
      } catch {}
    }
  }, [enabled, providers, allowed, id, label, settings, update]);
  return null;
}
