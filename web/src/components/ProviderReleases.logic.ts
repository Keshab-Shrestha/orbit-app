import { Atom } from "effect/reactivity";
import type { EnvironmentId, ServerProvider } from "@orbit/contracts";
import { providerModelKey } from "../modelOrdering";

export const recentModelsAtom = Atom.family((_id: EnvironmentId | null) =>
  Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive),
);

export const releaseInterval = 60 * 60 * 1000;
const badgeDuration = 7 * 24 * releaseInterval;

export function recordModels(
  history: Map<string, number>,
  providers: readonly ServerProvider[],
  now: number,
) {
  const added: string[] = [];
  const badges = new Set<string>();
  for (const provider of providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.status === "error" ||
      provider.availability === "unavailable"
    )
      continue;
    const models = provider.models.filter((model) => !model.isCustom && !model.isLegacy);
    if (!models.length) continue;
    const baseline = JSON.stringify([provider.instanceId, provider.driver]);
    const known = history.has(baseline);
    for (const model of models) {
      const key = JSON.stringify([provider.instanceId, provider.driver, model.slug]);
      if (!history.has(key)) {
        history.set(key, known ? now : 0);
        if (known || model.badge === "new") added.push(model.name);
      }
      const first = history.get(key)!;
      if (first > 0 && now >= first && now - first < badgeDuration) {
        badges.add(providerModelKey(provider.instanceId, model.slug));
      }
    }
    history.set(baseline, 0);
  }
  return { added: [...new Set(added)], badges };
}

export function loadReleaseHistory(id: string): Map<string, number> {
  try {
    const records: unknown = JSON.parse(localStorage.getItem(id) ?? "[]");
    if (Array.isArray(records))
      return new Map(
        records.filter(
          (entry) =>
            Array.isArray(entry) && typeof entry[0] === "string" && Number.isFinite(entry[1]),
        ),
      );
  } catch {}
  return new Map();
}
