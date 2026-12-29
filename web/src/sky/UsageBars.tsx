import type { ReactNode } from "react";

export interface UsageBar {
  readonly id: string;
  readonly name: string;
  readonly icon: ReactNode;
  readonly color: string;
  readonly value: number;
  readonly amount: string;
  readonly detail: string;
  readonly dim?: boolean;
  readonly onOpen?: () => void;
}

/** Bars on one scale: the longest bar is the largest value. */
export function UsageBars({ label, bars, empty }: { readonly label: string; readonly bars: readonly UsageBar[]; readonly empty: string }) {
  const peak = bars.reduce((most, bar) => Math.max(most, bar.value), 0);
  if (bars.length === 0) return <p className="usage-none">{empty}</p>;
  return (
    <ul className="usage-bars" aria-label={label}>
      {bars.map((bar) => {
        const row = (
          <>
            <span className="usage-who">{bar.icon}<span>{bar.name}</span></span>
            <span className="usage-amount">{bar.amount}</span>
            <span aria-hidden className="usage-track">{bar.value > 0 && <i style={{ width: `max(6px, ${(bar.value / peak) * 100}%)`, background: bar.color }} />}</span>
            <span className="usage-detail">{bar.detail}</span>
          </>
        );
        return <li key={bar.id} data-dim={bar.dim || undefined}>{bar.onOpen ? <button type="button" onClick={bar.onOpen}>{row}</button> : <div>{row}</div>}</li>;
      })}
    </ul>
  );
}
