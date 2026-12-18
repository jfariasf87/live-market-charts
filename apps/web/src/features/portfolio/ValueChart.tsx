// Ported from DegenView src/ui/portfolio/charts.rs (the value chart: one line, its range, the
// point under the pointer) (GPL-3.0-only).
// The portfolio's value over a range, as one line in the text colour (colour carries no meaning
// here: there is one series), with its high and low on the right and a readout of the point under
// the pointer or the finger. The figures are also in a hidden table for assistive technology. Its
// dates are written in the zone the history was asked for, whose midnights stamp the daily
// points, not the device's.
import { formatCurrencyCompact, type PortfolioValueFormatter } from '@md/core/portfolio/format';
import type { PortfolioCurrency, ValuationSnapshot } from '@md/protocol/portfolio';
import { useState } from 'react';
import { useLanguage, useMessages } from '../../i18n/index.ts';

const WIDTH = 640;
const HEIGHT = 200;
const PAD = { top: 12, right: 56, bottom: 22, left: 8 } as const;

/** A coordinate to a tenth of a unit, which is all a path needs. */
function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function dateText(time: number, withTime: boolean, language: string, timeZone: string): string {
  return new Date(time).toLocaleString(language, {
    timeZone,
    month: 'short',
    day: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }),
  });
}

/**
 * Where `clientX, clientY` falls in the chart's own units (its view box), through the inverse of
 * the transform the browser draws the chart with (`getScreenCTM`). The view box keeps its
 * proportions, so a chart wider than it is drawn centred, with empty margins at its sides that a
 * share of the element's width would count as the line's. `null` while it is drawn nowhere; a
 * transform drawn to nothing (no size) has no inverse and gives no number, which picks no point.
 */
function viewBoxX(element: SVGSVGElement, clientX: number, clientY: number): number | null {
  const matrix = element.getScreenCTM();
  if (matrix === null) return null;
  const { a, b, c, d, e, f } = matrix;
  return (d * (clientX - e) - c * (clientY - f)) / (a * d - b * c);
}

export interface ValueChartProps {
  readonly points: readonly ValuationSnapshot[];
  readonly currency: PortfolioCurrency;
  readonly format: PortfolioValueFormatter;
  /** Points are hours apart (the 1D range): times are shown with the hour. */
  readonly intraday: boolean;
  /** The zone the history was asked for (an IANA name): every date is written in it. */
  readonly timeZone: string;
}

/** The value line. Needs two points; the caller says what to show with fewer. */
export function ValueChart({ points, currency, format, intraday, timeZone }: ValueChartProps) {
  const m = useMessages();
  const language = useLanguage();
  const [hovered, setHovered] = useState<number | null>(null);
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined || points.length < 2) return null;
  const values = points.map((point) => point.value);
  const high = Math.max(...values);
  const low = Math.min(...values);
  const span = high - low || Math.max(Math.abs(high), 1);
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const x = (index: number) => PAD.left + (plotWidth * index) / (points.length - 1);
  const y = (value: number) => PAD.top + plotHeight * (1 - (value - low) / span);
  const path = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${tenth(x(index))},${tenth(y(point.value))}`)
    .join(' ');
  const under = hovered === null ? undefined : points[hovered];

  const date = (time: number) => dateText(time, intraday, language, timeZone);
  const pick = (clientX: number, clientY: number, element: SVGSVGElement) => {
    const local = viewBoxX(element, clientX, clientY);
    if (local === null) return;
    const index = Math.round(((local - PAD.left) / plotWidth) * (points.length - 1));
    setHovered(Math.min(points.length - 1, Math.max(0, index)));
  };

  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="min-h-5 text-caption text-text-secondary">
        {under === undefined
          ? `${date(first.time)} – ${date(last.time)}`
          : `${date(under.time)}: ${format.money(under.value)}${under.complete ? '' : m.portfolio.valueChart.unpricedSuffix}`}
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-48 w-full touch-none text-text select-none"
        role="img"
        aria-label={m.portfolio.valueChart.ariaLabel}
        onPointerMove={(event) => pick(event.clientX, event.clientY, event.currentTarget)}
        onPointerDown={(event) => pick(event.clientX, event.clientY, event.currentTarget)}
        onPointerLeave={() => setHovered(null)}
      >
        <line
          x1={PAD.left}
          x2={WIDTH - PAD.right}
          y1={y(low)}
          y2={y(low)}
          className="stroke-separator"
          strokeWidth={1}
        />
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" />
        <text x={WIDTH - PAD.right + 6} y={y(high) + 4} className="fill-text-secondary text-[11px]">
          {format.privacy ? '' : formatCurrencyCompact(currency, high)}
        </text>
        <text x={WIDTH - PAD.right + 6} y={y(low) + 4} className="fill-text-secondary text-[11px]">
          {format.privacy ? '' : formatCurrencyCompact(currency, low)}
        </text>
        {under === undefined || hovered === null ? null : (
          <>
            <line
              x1={x(hovered)}
              x2={x(hovered)}
              y1={PAD.top}
              y2={HEIGHT - PAD.bottom}
              className="stroke-text-tertiary"
              strokeWidth={1}
            />
            <circle cx={x(hovered)} cy={y(under.value)} r={4} fill="currentColor" />
          </>
        )}
      </svg>
      <table className="sr-only">
        <caption>{m.portfolio.valueChart.tableCaption}</caption>
        <tbody>
          {points.map((point) => (
            <tr key={point.time}>
              <th scope="row">{date(point.time)}</th>
              <td>{format.money(point.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
