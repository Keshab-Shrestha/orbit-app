import type { TokenMixPart } from "../api";
import { donutArcs } from "./chartMath";
import { formatPercent, formatTokens } from "./format";

const FILLS = ["var(--orbit-live)", "var(--orbit-warn)", "var(--orbit-success)"] as const;
const SIZE = 140;

/** A ring with a legend. The legend lists every number, so colour is not the only cue. */
export function TokenMix({ parts }: { readonly parts: ReadonlyArray<TokenMixPart> }) {
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  const arcs = donutArcs(
    parts.map((part) => ({ label: part.label, value: part.tokens })),
    SIZE / 2,
    SIZE / 2,
    SIZE / 2 - 4,
    SIZE / 2 - 22,
  );
  const summary = `Token mix, ${formatTokens(total)} in total: ${parts
    .map((part) => `${part.label} ${formatTokens(part.tokens)}`)
    .join(", ")}`;
  return (
    <div className="flex flex-wrap items-center gap-5" data-testid="token-mix">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label={summary}
        className="size-[140px] shrink-0"
      >
        {arcs.length === 0 ? (
          <circle cx={SIZE / 2} cy={SIZE / 2} r={SIZE / 2 - 13} fill="none" stroke="var(--orbit-inset-bg-hover)" strokeWidth="18" />
        ) : (
          arcs.map((arc, index) => (
            <path
              key={arc.label}
              d={arc.path}
              fill={FILLS[index % FILLS.length]}
              stroke="var(--orbit-card-bg)"
              strokeWidth="2"
            />
          ))
        )}
        <text
          x={SIZE / 2}
          y={SIZE / 2 + 2}
          textAnchor="middle"
          fontWeight="600"
          fill="var(--orbit-fg)"
          className="text-[length:var(--orbit-text-metric)] tabular-nums tracking-tight"
        >
          {formatTokens(total)}
        </text>
        <text x={SIZE / 2} y={SIZE / 2 + 17} textAnchor="middle" className="text-[length:var(--orbit-text-caption)]" fill="var(--orbit-fg-2)">
          tokens
        </text>
      </svg>
      <ul className="m-0 flex min-w-52 flex-1 list-none flex-col gap-3 p-0 text-[length:var(--orbit-text-body)]">
        {parts.map((part, index) => {
          const share = total > 0 ? part.tokens / total : 0;
          const color = FILLS[index % FILLS.length];
          return (
            <li key={part.label} className="flex flex-col gap-1">
              <div className="flex items-center gap-2.5">
                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--orbit-fg)]">{part.label}</span>
                <span className="font-medium tabular-nums text-[var(--orbit-fg)]">{formatTokens(part.tokens)}</span>
                <span className="w-11 text-right text-[length:var(--orbit-text-caption)] tabular-nums text-[var(--orbit-fg-2)]">
                  {total > 0 ? formatPercent(share) : "0%"}
                </span>
              </div>
              <div aria-hidden="true" className="h-1 w-full overflow-hidden rounded-full bg-[var(--orbit-inset-bg)]">
                <div
                  className="h-full rounded-full transition-[width] duration-500 ease-[var(--orbit-ease-out)]"
                  style={{ width: `${Math.round(share * 100)}%`, background: color }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
