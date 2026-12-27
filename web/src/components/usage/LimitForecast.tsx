import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  collectLimitAccounts,
  planCapacity,
  type LimitPoolMember,
  type LimitPoolWindow,
} from "@orbit/shared/usageLimits";
import { environmentPresentations } from "../../state/presentation";
import { useLocalStorage } from "../../hooks/useLocalStorage";

type Point = { at: number; used: number; reset: number };
const hour = 3600000;
const keep = 25 * hour;
const cache = "orbit:limit-samples:v1";
const valid = Schema.decodeUnknownSync(
  Schema.Record(
    Schema.String,
    Schema.Array(Schema.Struct({ at: Schema.Finite, used: Schema.Finite, reset: Schema.Finite })),
  ),
);
const series = new Map<string, readonly Point[]>();
const listeners = new Set<() => void>();
let version = 0;
function publishVersion(){version += 1;}
function subscribe(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}
const keyOf = ({ account, window }: Pick<LimitPoolMember, "account" | "window">) =>
  JSON.stringify([account.driver, account.key, account.plan, window.kind, window.id]);
async function digest(key: string) {
  if (!globalThis.crypto?.subtle) return null;
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function LimitRecorder() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  useEffect(() => {
    let current = true;
    const now = Date.now();
    const incoming = collectLimitAccounts(presentations).flatMap((account) => {
      const at = Date.parse(account.limits.checkedAt);
      if (!Number.isFinite(at) || at < now - keep || at > now + 60000 || account.limits.unavailable)
        return [];
      return account.limits.windows.flatMap((window) => {
        const key = keyOf({ account, window });
        if ((series.get(key)?.at(-1)?.at ?? 0) >= at) return [];
        return [
          {
            key,
            point: { at, used: window.usedPercent, reset: Date.parse(window.resetsAt ?? "") || 0 },
          },
        ];
      });
    });
    if (!incoming.length) return;
    async function record() {
      const readings = await Promise.all(
        incoming.map(async (x) => ({ ...x, id: await digest(x.key).catch(() => null) })),
      );
      if (!current) return;
      let stored: Record<string, readonly Point[]> = {};
      try {
        stored = valid(JSON.parse(localStorage.getItem(cache) ?? "{}"));
      } catch {}
      for (const key of Object.keys(stored))
        if (!/^[0-9a-f]{64}$/.test(key) || (stored[key]?.at(-1)?.at ?? 0) < now - keep)
          delete stored[key];
      for (const { key, id, point } of readings) {
        let history = (series.get(key) ?? (id ? stored[id] : undefined) ?? []).filter(
          (p) => p.at >= now - keep && p.at < point.at && p.used >= 0 && p.used <= 100,
        );
        const last = history.at(-1);
        if (
          last &&
          (point.used < last.used ||
            (last.reset > 0 && last.reset <= point.at) ||
            Math.abs(last.reset - point.reset) > 120000)
        )
          history = [];
        if (
          last &&
          history.length > 1 &&
          Math.floor(last.at / 120000) === Math.floor(point.at / 120000)
        )
          history.pop();
        history.push(point);
        series.set(key, history);
        if (id) stored[id] = history;
      }
      try {
        localStorage.setItem(cache, JSON.stringify(stored));
      } catch {}
      publishVersion();
      listeners.forEach((f) => f());
    }
    void record();
    return () => {
      current = false;
    };
  }, [presentations]);
  return null;
}

export function useLimitMode() {
  const [detail, setDetail] = useLocalStorage("orbit:limit-details", false, Schema.Boolean);
  const [hours, setHours] = useLocalStorage("orbit:limit-hours", 6, Schema.Literals([1, 3, 6, 24]));
  return { detail, setDetail, hours, setHours };
}
export type Mode = ReturnType<typeof useLimitMode>;
export function LimitControls({ mode }: { mode: Mode }) {
  return (
    <div className="bt-toolbar">
      <div className="bt-choice">
        {["Simple", "Detailed"].map((x, i) => (
          <button
            type="button"
            key={x}
            aria-pressed={mode.detail === !!i}
            onClick={() => mode.setDetail(!!i)}
          >
            {x}
          </button>
        ))}
      </div>
      <div className="flex gap-2 items-center text-xs text-muted-foreground">
        Recent pace
        <div className="bt-choice">
          {([1, 3, 6, 24] as const).map((h) => (
            <button
              key={h}
              type="button"
              aria-pressed={mode.hours === h}
              onClick={() => mode.setHours(h)}
            >
              {h}h
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
function forecast(m: LimitPoolMember, now: number, hours: number) {
  const at = Date.parse(m.account.limits.checkedAt);
  const reset = Date.parse(m.window.resetsAt ?? "") || 0;
  const used = m.window.usedPercent;
  const points = (series.get(keyOf(m)) ?? []).filter(
    (p) => p.at >= now - hours * hour && p.at <= at,
  );
  const first = points[0];
  const stale =
    !Number.isFinite(at) || now - at > hour / 2 || at > now + 60000 || (reset > 0 && reset <= now);
  const rate =
    stale || !first || at - first.at < 300000 || points.at(-1)?.at !== at || used < first.used
      ? null
      : ((used - first.used) * hour) / (at - first.at);
  return { at, reset, left: 100 - used, rate, points, stale };
}
type Reading = ReturnType<typeof forecast>;
function stamp(t: number) {
  return new Date(t).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}
function verdict(r: Reading, combined = false) {
  if (r.stale) return "Waiting for a fresh reading";
  if (r.left <= 0) return "Limit reached";
  if (r.rate === null) return "Learning pace · needs readings at least 5 min apart";
  if (!r.rate) return "No recent consumption";
  const end = r.at + (r.left * hour) / r.rate;
  if (!r.reset) return "Reset time unavailable";
  if (end <= Date.now()) return "May be depleted · refresh to confirm";
  if (end < r.reset) return "Estimated depletion " + stamp(end);
  return combined ? "Likely to last until the next reset" : "Likely to last until reset";
}
function rateText(rate: number | null) {
  return rate === null
    ? null
    : (rate > 0 && rate < 0.1 ? "<0.1" : rate.toFixed(1)) + "% of allowance / h";
}

function History({ reading: r }: { reading: Reading }) {
  const [selected, select] = useState<number | null>(null);
  const points = r.points;
  const first = points[0];
  if (!first || points.length < 2 || first.at >= r.at) return null;
  const x = (at: number) => Math.min(100, (100 * (at - first.at)) / (r.at - first.at));
  const idx = Math.min(selected ?? points.length - 1, points.length - 1);
  const p = points[idx]!;
  return (
    <div className="bt-history">
      <svg viewBox="0 0 100 32" preserveAspectRatio="none" width="100%" height="52" aria-hidden>
        {[8, 16, 24, 31].map((y) => (
          <path key={y} d={"M0 " + y + "H100"} stroke="var(--bt-line)" strokeWidth=".4" />
        ))}
        <polyline
          fill="none"
          vectorEffect="non-scaling-stroke"
          stroke="var(--bt-accent)"
          strokeWidth="2"
          points={points.map((v) => x(v.at) + "," + (1 + v.used * 0.3)).join(" ")}
        />
        <line x1={x(p.at)} x2={x(p.at)} y1="0" y2="32" stroke="currentColor" strokeWidth=".45" />
      </svg>
      <input
        type="range"
        aria-label="Inspect remaining quota history"
        aria-valuetext={stamp(p.at) + " · " + (100 - p.used).toFixed(1) + "% left"}
        className="w-full h-2 accent-[var(--bt-accent)]"
        min={0}
        max={points.length - 1}
        value={idx}
        onChange={(e) => select(e.target.valueAsNumber)}
        onBlur={() => select(null)}
      />
      <div className="bt-toolbar text-muted-foreground">
        <span>{stamp(p.at)}</span>
        <span>{(100 - p.used).toFixed(1)}% left</span>
      </div>
    </div>
  );
}
export function Forecast({
  pool,
  now,
  mode,
  name,
}: {
  pool: LimitPoolWindow;
  now: number;
  mode: Mode;
  name: (m: LimitPoolMember) => ReactNode;
}) {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  const rows = pool.members.map((m) => forecast(m, now, mode.hours));
  if (!rows.length) return null;
  const multi = rows.length > 1;
  const capacities = pool.members.map((m) => planCapacity(m.account, pool.kind));
  const weights = capacities.every((v) => v !== undefined) ? capacities : rows.map(() => 1);
  const sum = weights.reduce((a, b) => a + b, 0);
  const weighted = (f: (r: Reading) => number) =>
    rows.reduce((s, r, i) => s + f(r) * weights[i]!, 0) / sum;
  const combined: Reading = multi
    ? {
        at: Math.min(...rows.map((r) => r.at)),
        points: [],
        stale: rows.some((r) => r.stale),
        left: weighted((r) => r.left),
        rate: rows.every((r) => r.rate !== null) ? weighted((r) => r.rate!) : null,
        reset: Math.min(...rows.map((r) => r.reset)),
      }
    : rows[0]!;
  const resets = rows
    .map((r) => r.reset)
    .filter((t) => t > now)
    .sort((a, b) => a - b);
  return (
    <div className="col-span-full text-xs">
      <div className="bt-toolbar">
        <span className="font-medium">
          {multi ? "Combined · " : ""}
          {verdict(combined, multi)}
        </span>
        <span className="text-muted-foreground">
          {resets.length ? (multi ? "Next reset " : "Resets ") + stamp(resets[0]!) : null}
        </span>
      </div>
      {mode.detail && (
        <div className="mt-2">
          {multi && (
            <p className="text-muted-foreground">
              {combined.rate !== null ? rateText(combined.rate) + " · " : ""}Assumes shared usage
              across {rows.length} accounts
            </p>
          )}
          {pool.members.map((m, i) => {
            const r = rows[i]!;
            return (
              <div
                key={m.account.key}
                className="grid items-center gap-3 py-3 border-t mt-2 sm:grid-cols-2"
              >
                <div className="grid min-w-0 gap-1">
                  <div className="bt-toolbar">
                    {name(m)}
                    <strong>{Math.round(r.left)}% left</strong>
                  </div>
                  <span>{rateText(r.rate)}</span>
                  {multi && <span>{verdict(r)}</span>}
                  <span className="text-muted-foreground">
                    {r.reset > now ? "Resets " + stamp(r.reset) : "No upcoming reset reported"}
                  </span>
                  {r.reset > now && r.rate !== null && (
                    <div className="bt-meter mt-1" title="Projected allowance remaining at reset">
                      <i
                        style={{
                          width: Math.max(0, r.left - (r.rate * (r.reset - r.at)) / hour) + "%",
                        }}
                      />
                    </div>
                  )}
                  {r.reset > now && r.rate !== null && (
                    <span className="text-muted-foreground">
                      Estimated{" "}
                      {Math.round(Math.max(0, r.left - (r.rate * (r.reset - r.at)) / hour))}% left
                      just before reset
                    </span>
                  )}
                </div>
                <History reading={r} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
