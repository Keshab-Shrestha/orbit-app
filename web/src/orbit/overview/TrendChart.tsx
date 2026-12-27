import { useCallback, useId, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { areaPath, linePath, niceMax, seriesPoints, ticks, type PlotBox } from "./chartMath";

export interface TrendPoint {
  readonly label: string;
  readonly value: number;
}

export interface TrendChartProps {
  /** What the chart shows, for example "Tokens per day". Used as the text alternative. */
  readonly title: string;
  readonly points: ReadonlyArray<TrendPoint>;
  readonly formatValue: (value: number) => string;
}

const DEFAULT_WIDTH = 900;
const MIN_HEIGHT = 160;

/**
 * An area and line chart in SVG with a soft gradient fill. Dots mark every day and the last value is written out,
 * so colour is not the only cue. A hidden table repeats the numbers for screen readers.
 */
export function TrendChart({ title, points, formatValue }: TrendChartProps) {
  const gradientId = useId();
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const measure = useCallback((figure: HTMLElement) => {
    const updateWidth = () => {
      const measuredWidth = figure.getBoundingClientRect().width;
      if (measuredWidth > 0) setWidth(measuredWidth);
    };
    updateWidth();
    return observeResize(figure, updateWidth);
  }, []);
  // Match the viewBox to the displayed width so SVG labels keep their CSS font size.
  const box: PlotBox = {
    width,
    height: Math.max(MIN_HEIGHT, width * MIN_HEIGHT / DEFAULT_WIDTH),
    left: 52,
    right: 28,
    top: 16,
    bottom: 28,
  };
  const values = points.map((point) => point.value);
  const max = niceMax(Math.max(0, ...values));
  const plotted = seriesPoints(values, box, max);
  const baseY = box.height - box.bottom;
  const summary = `${title}: ${points.map((p) => `${p.label} ${formatValue(p.value)}`).join(", ")}`;
  const last = plotted[plotted.length - 1];
  const lastPoint = points[points.length - 1];
  return (
    <figure ref={measure} className="m-0">
      <svg
        viewBox={`0 0 ${box.width} ${box.height}`}
        role="img"
        aria-label={summary}
        className="block h-auto w-full"
        data-testid="trend-chart"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--orbit-live)" stopOpacity="0.24" />
            <stop offset="85%" stopColor="var(--orbit-live)" stopOpacity="0.02" />
            <stop offset="100%" stopColor="var(--orbit-live)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks(max, 5).map((tick) => {
          const y = baseY - (tick / max) * (baseY - box.top);
          return (
            <g key={tick}>
              <line
                x1={box.left}
                x2={box.width - box.right}
                y1={y}
                y2={y}
                stroke={tick === 0 ? "var(--orbit-border)" : "var(--orbit-border-subtle)"}
                strokeDasharray={tick === 0 ? undefined : "3 5"}
              />
              <text
                x={box.left - 8}
                y={y + 3.5}
                textAnchor="end"
                fill="var(--orbit-fg-2)"
                className="text-[length:var(--orbit-text-caption)] tabular-nums"
              >
                {formatValue(tick)}
              </text>
            </g>
          );
        })}
        <path d={areaPath(plotted, baseY)} fill={`url(#${gradientId})`} />
        <path
          d={linePath(plotted)}
          fill="none"
          stroke="var(--orbit-live)"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {plotted.map((p, index) => {
          const isLast = index === plotted.length - 1;
          return (
            <g key={points[index]?.label ?? index}>
              {isLast ? (
                <circle cx={p.x} cy={p.y} r="7" fill="var(--orbit-live)" fillOpacity="0.18" />
              ) : null}
              <circle
                cx={p.x}
                cy={p.y}
                r={isLast ? "3.75" : "3"}
                fill={isLast ? "var(--orbit-live)" : "var(--orbit-card-bg)"}
                stroke="var(--orbit-live)"
                strokeWidth="1.75"
              />
              <text x={p.x} y={box.height - 8} textAnchor="middle" className="text-[length:var(--orbit-text-caption)]" fill="var(--orbit-fg-2)">
                {points[index]?.label}
              </text>
            </g>
          );
        })}
        {last && lastPoint ? (
          <text
            x={last.x}
            y={Math.max(12, last.y - 11)}
            textAnchor="end"
            fontWeight="600"
            fill="var(--orbit-fg)"
            className="text-[length:var(--orbit-text-caption)] tabular-nums"
          >
            {formatValue(lastPoint.value)}
          </text>
        ) : null}
      </svg>
      <figcaption className="sr-only">
        <table>
          <caption>{title}</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Value</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.label}>
                <th scope="row">{point.label}</th>
                <td>{formatValue(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figcaption>
    </figure>
  );
}
