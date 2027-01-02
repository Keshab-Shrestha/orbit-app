import { useAtomValue } from "@effect/atom-react";
import { PROVIDER_DISPLAY_NAMES, type EnvironmentId, type UsageProviderKind } from "@orbit/contracts";
import { collectLimitAccounts, collectLimitPools, displayLimitWindows } from "@orbit/shared/usageLimits";
import { PROVIDER_PRESENTATION } from "../components/usage/usageProviders";
import { useNowMinute } from "../hooks/useNowMinute";
import { usePrimarySettings } from "../hooks/useSettings";
import { environmentPresentations } from "../state/presentation";
import { formatShortTimestamp } from "../timestampFormat";
import { dayInWords, waitInWords } from "./limitWords";

/** At this share left or less, the ring takes the warning color, like the window bar. */
const LOW = 20;
// Each limit is one belt of fine lines, from the outside to the inside.
const BELTS = [[92, 89, 86, 83, 80], [73, 70.5, 68], [61.5, 59]];

interface Limit {
  readonly id: string;
  readonly provider: string;
  readonly window: string;
  readonly left: number;
  readonly resetsAt: number | null;
}

/** The plan limits that count now, the tightest first. */
function useLimits(environmentIds: ReadonlySet<EnvironmentId> | null, hidden: ReadonlySet<UsageProviderKind>, now: number): readonly Limit[] {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const hiddenDrivers = new Set([...hidden].map((kind) => PROVIDER_PRESENTATION[kind].driverKind));
  const chosen = new Map([...presentations].filter(([id]) => environmentIds === null || environmentIds.has(id)));
  const accounts = collectLimitAccounts(chosen).filter((account) => !hiddenDrivers.has(account.driver));
  return collectLimitPools(accounts, now)
    .flatMap((pool) =>
      displayLimitWindows(pool).map((window) => {
        const resets = window.resets.map((reset) => reset.at).filter((at) => at > now);
        return {
          id: pool.driver + ":" + window.id,
          provider: PROVIDER_DISPLAY_NAMES[pool.driver] ?? pool.driver,
          window: window.label,
          left: Math.round(window.remainingPercent),
          resetsAt: resets.length ? Math.min(...resets) : null,
        };
      }),
    )
    .sort((a, b) => a.left - b.left);
}

/** What is left of the plan, as the belts of the planet. The outer belt is the limit that ends first. */
export function LimitRing({ environmentIds, hidden, onAll }: {
  readonly environmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hidden: ReadonlySet<UsageProviderKind>;
  readonly onAll: () => void;
}) {
  const now = Date.parse(useNowMinute());
  const format = usePrimarySettings((settings) => settings.timestampFormat);
  const limits = useLimits(environmentIds, hidden, now);
  const [first] = limits;
  if (!first)
    return (
      <div className="limit-ring">
        <div className="limit-dial" data-empty="">
          <svg viewBox="-100 -100 200 200" aria-hidden>{BELTS[0]!.map((r) => <circle key={r} className="belt-track" r={r} />)}</svg>
          <p className="limit-now"><span>No plan limit</span></p>
        </div>
        <p className="limit-reset"><span>Connect a provider with a plan to see what is left.</span></p>
        <button type="button" className="limit-all" onClick={onAll}>Open Limits</button>
      </div>
    );
  const reset = first.resetsAt === null ? "No reset time is known" : `Resets in ${waitInWords(first.resetsAt - now)}`;
  const at = first.resetsAt === null ? "" : `${dayInWords(first.resetsAt, now)} at ${formatShortTimestamp(new Date(first.resetsAt).toISOString(), format)}`;
  return (
    <div className="limit-ring">
      <div className="limit-dial" data-low={first.left <= LOW || undefined}>
        <svg viewBox="-100 -100 200 200" role="img" aria-label={limits.slice(0, BELTS.length).map((limit) => `${limit.provider} ${limit.window}: ${limit.left}% left`).join(", ")}>
          {limits.slice(0, BELTS.length).map((limit, index) => (
            <g key={limit.id} data-belt={index}>
              {BELTS[index]!.map((r) => <circle key={r} className="belt-track" r={r} />)}
              {limit.left > 0 && BELTS[index]!.map((r) => <circle key={r} className="belt" r={r} pathLength={100} strokeDasharray={`${limit.left} 100`} transform="rotate(-90)" />)}
            </g>
          ))}
        </svg>
        <p className="limit-now"><b>{first.left}%</b><span>{first.provider} left</span></p>
      </div>
      <p className="limit-reset"><strong>{reset}</strong><span>{first.window} limit{at && ", " + at}</span></p>
      {limits.length > 1 && (
        <ul className="limit-rest">
          {limits.slice(1, 4).map((limit, index) => (
            <li key={limit.id} data-belt={index + 1}><span>{limit.provider === first.provider ? limit.window : limit.provider + " " + limit.window}</span><b>{limit.left}% left</b></li>
          ))}
        </ul>
      )}
      <button type="button" className="limit-all" onClick={onAll}>All limits</button>
    </div>
  );
}
