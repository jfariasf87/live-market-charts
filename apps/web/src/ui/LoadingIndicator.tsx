// Ported from DegenView src/ui/kit/loading.rs (`LoadingIndicator`) (GPL-3.0-only).
// The one busy state of the app: a mini candle chart scrolling left (ui-style.md, Busy states use
// the candle indicator), never a spinner. Under 20 px it is three bare bodies; from 20 the candles
// have wicks; from 28 they take the up and down colours. Below that, or with `color`, one colour.
import type { CSSProperties } from 'react';

/** A candle of the strip: its body and wick, as shares of the indicator's height, and its side. */
interface StripCandle {
  readonly open: number;
  readonly close: number;
  readonly high: number;
  readonly low: number;
}

/** The strip the indicator scrolls through, repeating: a gentle climb with pullbacks. */
const STRIP: readonly StripCandle[] = [
  { open: 0.62, close: 0.42, high: 0.34, low: 0.7 },
  { open: 0.44, close: 0.56, high: 0.38, low: 0.64 },
  { open: 0.54, close: 0.3, high: 0.22, low: 0.6 },
  { open: 0.32, close: 0.4, high: 0.26, low: 0.48 },
  { open: 0.38, close: 0.18, high: 0.12, low: 0.44 },
  { open: 0.2, close: 0.34, high: 0.14, low: 0.4 },
];

/** How a size draws (`LoadingIndicator::size`). */
export function candleLook(size: number): {
  readonly count: number;
  readonly wicks: boolean;
  readonly colored: boolean;
} {
  return { count: size < 20 ? 3 : 4, wicks: size >= 20, colored: size >= 28 };
}

export interface LoadingIndicatorProps {
  /** The side of the square it fills, in CSS pixels. */
  readonly size?: number;
  /** One colour for every candle (a busy button's text colour); default: by size. */
  readonly color?: string;
  /** Read by assistive technology; absent when the surrounding text already says it. */
  readonly label?: string;
}

/** The candle indicator, `size` pixels square. */
export function LoadingIndicator({ size = 16, color, label }: LoadingIndicatorProps) {
  const { count, wicks, colored } = candleLook(size);
  const slot = size / count;
  const body = Math.max(slot * 0.56, 1.5);
  const candles = [...STRIP, ...STRIP].slice(0, count + 1);
  const style = { '--md-candle-step': `${-slot}px` } as CSSProperties;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role={label === undefined ? 'presentation' : 'img'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className="shrink-0 overflow-hidden"
    >
      <g className="md-candles" style={style}>
        {candles.map((candle, index) => {
          const up = candle.close < candle.open;
          const fill =
            color ??
            (colored ? (up ? 'var(--md-up)' : 'var(--md-down)') : 'var(--md-text-secondary)');
          const x = index * slot + (slot - body) / 2;
          const top = Math.min(candle.open, candle.close) * size;
          const height = Math.max(Math.abs(candle.close - candle.open) * size, 1);
          return (
            <g key={index} data-candle="">
              {wicks ? (
                <rect
                  x={x + body / 2 - 0.5}
                  y={candle.high * size}
                  width={1}
                  height={(candle.low - candle.high) * size}
                  fill={fill}
                />
              ) : null}
              <rect
                x={x}
                y={top}
                width={body}
                height={height}
                rx={Math.min(body / 4, 1)}
                fill={fill}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
