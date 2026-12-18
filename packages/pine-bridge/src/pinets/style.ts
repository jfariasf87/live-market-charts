// Ported from DegenView src/pine/outputs/style_overrides.rs (GPL-3.0-only).
// Per-instance style overrides over a `PineOutputSnapshot`: reading an instance's `styleOverrides`,
// applying them, and the rows of the Style section. Keys are `<kind>.<outputId>.<attribute>`, the
// output id being the scanner's (`docs/pine-ts.md` §4.a). `visible` is stored only as `"false"`,
// `color` as an 8-digit RRGGBBAA hex string and `width` as an integer. A missing key means "as the
// script has it", and a key that matches no output is ignored.
import {
  type CandleOutput,
  type ColorOutput,
  DISPLAY,
  type PineOutputSnapshot,
  type PlotStyle,
  type StyleAttribute,
  type StyleKind,
  type StyleOverrides,
  type StyleRow,
} from '@md/protocol/pine';

/** The key of one attribute of one output. */
export function styleKey(kind: StyleKind, id: number, attribute: StyleAttribute): string {
  return `${kind}.${id}.${attribute}`;
}

/** Whether the user hid the output. */
export function isHidden(overrides: StyleOverrides, kind: StyleKind, id: number): boolean {
  return overrides[styleKey(kind, id, 'visible')] === 'false';
}

/** The colour the user picked for the output, when the value reads as a `u32` in hex. */
export function overrideColor(
  overrides: StyleOverrides,
  kind: StyleKind,
  id: number,
): number | null {
  const value = overrides[styleKey(kind, id, 'color')];
  // `u32::from_str_radix(value, 16)`: hex digits after an optional `+`, within 32 bits.
  if (value === undefined || !/^\+?[0-9a-fA-F]+$/.test(value)) return null;
  const color = Number.parseInt(value, 16);
  return color <= 0xffff_ffff ? color : null;
}

/** The line width the user picked for the output, clamped to 1–20. */
export function overrideWidth(
  overrides: StyleOverrides,
  kind: StyleKind,
  id: number,
): number | null {
  const value = overrides[styleKey(kind, id, 'width')];
  // `value.parse::<usize>()`: decimal digits after an optional `+`.
  if (value === undefined || !/^\+?\d+$/.test(value)) return null;
  return Math.min(Math.max(Number(value), 1), 20);
}

/** `overrides` with one attribute set, or removed when `value` is `null`. */
export function settingStyle(
  overrides: StyleOverrides,
  kind: StyleKind,
  id: number,
  attribute: StyleAttribute,
  value: string | null,
): StyleOverrides {
  const key = styleKey(kind, id, attribute);
  const { [key]: _removed, ...rest } = overrides;
  return value === null ? rest : { ...rest, [key]: value };
}

/** The key prefix shared by `row`'s overrides. */
export function styleRowId(row: StyleRow): string {
  return `${row.kind}.${row.outputId}`;
}

/** Whether the user changed anything about `row`. */
export function hasStyleChanges(overrides: StyleOverrides, row: StyleRow): boolean {
  const prefix = `${styleRowId(row)}.`;
  return Object.keys(overrides).some((key) => key.startsWith(prefix));
}

/** `overrides` without any choice about `row`. */
export function clearedStyle(overrides: StyleOverrides, row: StyleRow): StyleOverrides {
  const prefix = `${styleRowId(row)}.`;
  return Object.fromEntries(Object.entries(overrides).filter(([key]) => !key.startsWith(prefix)));
}

/** An RRGGBBAA colour as an 8-digit upper-case hex string. */
export function styleHex(rgba: number): string {
  return rgba.toString(16).toUpperCase().padStart(8, '0');
}

/**
 * The overrides that still belong to one of `rows`; the rest are left over from an edited script.
 */
export function prunedStyle(overrides: StyleOverrides, rows: readonly StyleRow[]): StyleOverrides {
  const prefixes = rows.map((row) => `${styleRowId(row)}.`);
  return Object.fromEntries(
    Object.entries(overrides).filter(([key]) => prefixes.some((prefix) => key.startsWith(prefix))),
  );
}

/**
 * `snapshot` with the user's style choices applied. A hidden plot, marker or candle stays in the
 * output with its pane display cleared, because a `fill()` may still reference a hidden plot; the
 * other kinds are dropped. `snapshot` is never changed: with no choices it is the answer itself,
 * and otherwise the answer shares every part it does not restyle.
 */
export function applyStyle(
  overrides: StyleOverrides,
  snapshot: PineOutputSnapshot,
): PineOutputSnapshot {
  if (Object.keys(overrides).length === 0) return snapshot;

  const plots = snapshot.plots.map((plot) => {
    const color = overrideColor(overrides, 'plot', plot.id);
    const width = overrideWidth(overrides, 'plot', plot.id);
    return {
      ...plot,
      display: isHidden(overrides, 'plot', plot.id) ? withoutPane(plot.display) : plot.display,
      color: color === null ? plot.color : recolored(plot.color, color),
      colors: color === null ? plot.colors : recoloredAll(plot.colors, color),
      lineWidth: width ?? plot.lineWidth,
    };
  });

  const hlines = snapshot.hlines
    .filter((line) => !isHidden(overrides, 'hline', line.id))
    .map((line) => ({ ...line, color: overrideColor(overrides, 'hline', line.id) ?? line.color }));

  const fills = snapshot.fills
    .filter((fill) => !isHidden(overrides, 'fill', fill.id))
    .map((fill) => {
      const color = overrideColor(overrides, 'fill', fill.id);
      return color === null ? fill : { ...fill, colors: recoloredAll(fill.colors, color) };
    });

  const markers = snapshot.markers.map((marker) => {
    const color = overrideColor(overrides, 'marker', marker.id);
    return {
      ...marker,
      display: isHidden(overrides, 'marker', marker.id)
        ? withoutPane(marker.display)
        : marker.display,
      color: color === null ? marker.color : recolored(marker.color, color),
      colors: color === null ? marker.colors : recoloredAll(marker.colors, color),
    };
  });

  return {
    ...snapshot,
    plots,
    hlines,
    fills,
    markers,
    candles: snapshot.candles.map((candle) => styledCandle(candle, overrides)),
    backgrounds: styled(snapshot.backgrounds, 'bgcolor', overrides),
    barColors: styled(snapshot.barColors, 'barcolor', overrides),
  };
}

/**
 * A candle series restyled. A bar the script left out is `null` in every column, and recolouring
 * or hiding keeps a `null` colour `null`, so every bar can be gone over alike.
 */
function styledCandle(candle: CandleOutput, overrides: StyleOverrides): CandleOutput {
  const body = overrideColor(overrides, 'candle', candle.id);
  // A conventional bar is one colour: recolouring it recolours all of it.
  const wick = candle.barStyle ? body : overrideColor(overrides, 'candlewick', candle.id);
  const border = candle.barStyle ? body : overrideColor(overrides, 'candleborder', candle.id);
  const hideWick = !candle.barStyle && isHidden(overrides, 'candlewick', candle.id);
  const hideBorder = !candle.barStyle && isHidden(overrides, 'candleborder', candle.id);
  return {
    ...candle,
    display: isHidden(overrides, 'candle', candle.id)
      ? withoutPane(candle.display)
      : candle.display,
    colors: body === null ? candle.colors : recoloredAll(candle.colors, body),
    wickColors: hideWick
      ? candle.wickColors.map(() => null)
      : wick === null
        ? candle.wickColors
        : recoloredAll(candle.wickColors, wick),
    borderColors: hideBorder
      ? candle.borderColors.map(() => null)
      : border === null
        ? candle.borderColors
        : recoloredAll(candle.borderColors, border),
  };
}

/** `bgcolor()` or `barcolor()` outputs, the hidden ones dropped and the others recoloured. */
function styled(
  outputs: readonly ColorOutput[],
  kind: StyleKind,
  overrides: StyleOverrides,
): ColorOutput[] {
  return outputs
    .filter((output) => !isHidden(overrides, kind, output.id))
    .map((output) => {
      const color = overrideColor(overrides, kind, output.id);
      return color === null ? output : { ...output, colors: recoloredAll(output.colors, color) };
    });
}

/** A display mask with the pane bit cleared, kept unsigned. */
function withoutPane(display: number): number {
  return (display & ~DISPLAY.pane) >>> 0;
}

/** A colour the user picked replaces a visible one; `na` and fully transparent stay as they are. */
function recoloredOptional(color: number | null, to: number): number | null {
  return color !== null && (color & 0xff) !== 0 ? to : color;
}

function recoloredAll(colors: readonly (number | null)[], to: number): (number | null)[] {
  return colors.map((color) => recoloredOptional(color, to));
}

function recolored(color: number, to: number): number {
  return (color & 0xff) !== 0 ? to : color;
}

/**
 * Every output of `snapshot` a user can style, ordered by output id and then kind. Outputs the
 * script itself keeps off the pane (`display.none`) are left out, and so is a candle series the
 * script made with `editable = false`.
 */
export function styleRows(snapshot: PineOutputSnapshot): StyleRow[] {
  const rows: StyleRow[] = [];
  const counts = new Map<StyleKind, number>();
  const push = (
    kind: StyleKind,
    outputId: number,
    title: string | null,
    fallback: string,
    defaultColor: number | null,
    defaultWidth: number | null,
  ): void => {
    const count = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, count);
    rows.push({
      kind,
      outputId,
      title: title !== null && title !== '' ? title : `${fallback} ${count}`,
      defaultColor,
      defaultWidth,
    });
  };

  for (const plot of snapshot.plots) {
    if ((plot.display & DISPLAY.pane) !== 0) {
      const width = WIDTH_STYLES.has(plot.style) ? plot.lineWidth : null;
      push('plot', plot.id, plot.title, 'Plot', fixedColor(plot.colors), width);
    }
  }
  for (const line of snapshot.hlines) {
    push('hline', line.id, line.title, 'Level', line.color, null);
  }
  for (const fill of snapshot.fills) {
    const gradient = fill.gradientTopColors.some((color) => color !== null);
    push('fill', fill.id, fill.title, 'Fill', gradient ? null : fixedColor(fill.colors), null);
  }
  for (const marker of snapshot.markers) {
    if ((marker.display & DISPLAY.pane) !== 0) {
      const fallback = marker.markerKind === 'shape' ? 'Shape' : 'Character';
      push('marker', marker.id, marker.title, fallback, fixedColor(marker.colors), null);
    }
  }
  for (const candle of snapshot.candles) {
    if ((candle.display & DISPLAY.pane) !== 0 && candle.editable) {
      const fallback = candle.barStyle ? 'Bars' : 'Candles';
      push('candle', candle.id, candle.title, fallback, fixedColor(candle.colors), null);
      // A candle has a wick and a border of its own to restyle; a bar does not.
      if (!candle.barStyle) {
        const titled = (suffix: string): string | null =>
          candle.title !== null && candle.title !== '' ? `${candle.title} ${suffix}` : null;
        push(
          'candlewick',
          candle.id,
          titled('wick'),
          'Candle Wick',
          fixedColor(candle.wickColors),
          null,
        );
        push(
          'candleborder',
          candle.id,
          titled('border'),
          'Candle Border',
          fixedColor(candle.borderColors),
          null,
        );
      }
    }
  }
  for (const background of snapshot.backgrounds) {
    push(
      'bgcolor',
      background.id,
      background.title,
      'Background',
      fixedColor(background.colors),
      null,
    );
  }
  for (const barColor of snapshot.barColors) {
    push('barcolor', barColor.id, barColor.title, 'Bar Color', fixedColor(barColor.colors), null);
  }

  // `sort_by_key(|row| (row.output_id, row.kind.raw_value()))`: stable, kinds by their spelling.
  return rows.sort(
    (a, b) => a.outputId - b.outputId || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
}

/** The plot styles that draw a single line and so offer a width control. */
const WIDTH_STYLES: ReadonlySet<PlotStyle> = new Set([
  'line',
  'stepline',
  'stepline_diamond',
  'circles',
  'cross',
]);

/** The one colour every visible bar uses, or `null` when the script varies it (or shows none). */
function fixedColor(colors: readonly (number | null)[]): number | null {
  const visible = new Set<number>();
  for (const color of colors) {
    if (color !== null && (color & 0xff) !== 0) visible.add(color);
  }
  const [only] = visible;
  return visible.size === 1 && only !== undefined ? only : null;
}
