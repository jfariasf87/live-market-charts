// The chart's legend: always in the plot's top-left corner, naming the market, its exchange and its
// timeframe and a bar's values and change (the crosshair's, or the newest at rest), in inks that
// read on the chart's background; in place of the boxed readout. Its place, over the app's header,
// does not move with the crosshair, and it says where that place ends.
import { BAR_FIELDS, BAR_STRIDE } from '@md/protocol/base';
import { CHART_STYLE_DEFAULTS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { barAt, barCount, type FrameState, RecordingContext } from '../api/index.ts';
import {
  type Drawn,
  type DrawnText,
  gather,
  HOUR,
  PALETTE,
  paintAll,
  series,
} from '../engine/testing.ts';
import { VALUES_HOLD_MS } from '../interaction/gestures.ts';
import { Rig } from '../interaction/testing.ts';
import { packedCss, withOpacity } from '../theme/index.ts';
import { attachCrosshair } from './index.ts';
import {
  LEGEND_WASH_OPACITY,
  legendBar,
  legendChange,
  legendFont,
  legendItems,
  legendTitle,
  paintLegend,
} from './legend.ts';
import { READOUT_BOX_OPACITY } from './readout.ts';

const UP = packedCss(CHART_STYLE_DEFAULTS.bullish);
const DOWN = packedCss(CHART_STYLE_DEFAULTS.bearish);
const TITLE = 'BTCUSDT · Binance · 1h';

/** A chart as the app makes it: the crosshair with the legend. */
function appRig(legend = true): Rig {
  const rig = new Rig();
  rig.engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
  rig.engine.setBars(series(300));
  attachCrosshair(rig.engine, rig.interaction, {
    now: () => rig.now,
    ...(legend ? { legend } : {}),
  });
  rig.paint();
  return rig;
}

/** What the crosshair's canvas shows. */
function overlay(rig: Rig): Drawn {
  return gather(paintAll(rig.engine).overlay.displayList());
}

function hover(rig: Rig, fraction: number): number {
  const { plot, window } = rig.frame();
  const x = plot.x + plot.width * fraction;
  rig.send('move', { x, y: plot.y + plot.height / 2 });
  return window.start + Math.floor((x - plot.x) / window.slotWidth - window.lead);
}

/** The legend's texts: everything set in its font, in reading order. */
function legendTexts(rig: Rig): DrawnText[] {
  const frame = rig.frame();
  const fonts = new Set([legendFont(frame, 'bar'), legendFont(frame, 'title')]);
  return overlay(rig).texts.filter((text) => fonts.has(text.font));
}

const words = (rig: Rig): string[] => legendTexts(rig).map((text) => text.text);

/** The legend's words for the bar at `index`, as the frame formats them. */
function expected(frame: FrameState, index: number): string[] {
  const bar = barAt(frame.bars, index);
  const before = barAt(frame.bars, index - 1);
  if (bar === null || before === null) throw new Error('no such bar');
  const { price } = frame.format;
  const change = legendChange(bar, before.close);
  return [
    TITLE,
    'O ',
    price(bar.open),
    'H ',
    price(bar.high),
    'L ',
    price(bar.low),
    'C ',
    price(bar.close),
    'Vol ',
    legendItems(frame, index).find((item) => item.label === 'Vol')?.value ?? '',
    'Chg ',
    change?.text ?? '',
  ];
}

function luminance(color: string): number {
  const rgb = /^#([0-9a-f]{6})$/i.exec(color);
  const parts =
    rgb === null
      ? (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
      : [0, 2, 4].map((at) => Number.parseInt((rgb[1] ?? '').slice(at, at + 2), 16));
  const [r = 0, g = 0, b = 0] = parts.map((value) => {
    const share = value / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('the legend’s words', () => {
  it('names the market, its exchange and its timeframe, by its title where it has one', () => {
    const rig = appRig();
    expect(legendTitle(rig.frame())).toBe(TITLE);
    rig.engine.setMarket({
      market: { source: 'binance', symbol: 'BTCUSDT' },
      timeframe: '1h',
      title: 'Bitcoin',
    });
    expect(legendTitle(rig.frame())).toBe('Bitcoin · Binance · 1h');
    rig.engine.setMarket(null);
    expect(legendTitle(rig.frame())).toBeNull();
  });

  it('writes the change from the close before, signed, in per cent to two places', () => {
    const bar = { openTime: 0, closeTime: 1, open: 100, high: 0, low: 0, close: 103.7, volume: 0 };
    expect(legendChange(bar, 100)).toEqual({ text: '+3.70%', rising: true });
    expect(legendChange({ ...bar, close: 96.3 }, 100)).toEqual({ text: '−3.70%', rising: false });
    expect(legendChange({ ...bar, close: 150 }, 200)).toEqual({ text: '−25.00%', rising: false });
  });

  it('measures the first bar from its own open, and a change that rounds to nothing has no sign', () => {
    const bar = { openTime: 0, closeTime: 1, open: 50, high: 0, low: 0, close: 51, volume: 0 };
    expect(legendChange(bar, null)).toEqual({ text: '+2.00%', rising: true });
    expect(legendChange({ ...bar, close: 100.004 }, 100)).toEqual({ text: '0.00%', rising: true });
    expect(legendChange({ ...bar, close: 99.999 }, 100)).toEqual({ text: '0.00%', rising: false });
  });

  it('writes no change where there is nothing to measure from', () => {
    const bar = { openTime: 0, closeTime: 1, open: 0, high: 0, low: 0, close: 5, volume: 0 };
    expect(legendChange(bar, 0)).toBeNull();
    expect(legendChange(bar, null)).toBeNull();
    expect(legendChange(bar, Number.NaN)).toBeNull();
    expect(legendChange({ ...bar, close: Number.NaN }, 100)).toBeNull();
  });

  it('names the bar under the crosshair, and the newest with none or with one past the bars', () => {
    const frame = appRig().frame();
    const newest = barCount(frame.bars) - 1;
    expect(legendBar(frame, null)?.index).toBe(newest);
    expect(legendBar(frame, 120)?.index).toBe(120);
    expect(legendBar(frame, newest + 4)?.index).toBe(newest);
    expect(legendBar(frame, -1)?.index).toBe(newest);
  });

  it('has only the title while the chart holds no bar', () => {
    const rig = appRig();
    rig.engine.setBars(new Float64Array(0));
    expect(legendItems(rig.frame(), null)).toEqual([{ label: '', value: TITLE, tone: 'title' }]);
  });
});

describe('the legend on the chart', () => {
  it('is there at rest, with no pointer over the chart, on the newest bar', () => {
    const rig = appRig();
    const frame = rig.frame();
    expect(words(rig)).toEqual(expected(frame, barCount(frame.bars) - 1));
  });

  it('follows the crosshair to the bar under it, and goes back to the newest when it leaves', () => {
    const rig = appRig();
    const index = hover(rig, 0.4);
    const frame = rig.frame();
    const newest = barCount(frame.bars) - 1;
    expect(index).toBeLessThan(newest);
    expect(words(rig)).toEqual(expected(frame, index));
    rig.send('leave', { x: -10, y: -10 });
    expect(words(rig)).toEqual(expected(frame, newest));
  });

  it('names the newest bar with the crosshair past the bars', () => {
    const rig = appRig();
    hover(rig, 0.999);
    const frame = rig.frame();
    expect(words(rig)).toEqual(expected(frame, barCount(frame.bars) - 1));
  });

  it('follows a finger held still on a touch screen, and goes back to the newest as it lifts', () => {
    const rig = appRig();
    const { plot, window } = rig.frame();
    const at = (fraction: number) => ({
      x: plot.x + plot.width * fraction,
      y: plot.y + plot.height / 2,
    });
    const barAtX = (x: number) =>
      window.start + Math.floor((x - plot.x) / window.slotWidth - window.lead);
    const newest = expected(rig.frame(), barCount(rig.frame().bars) - 1);
    // A tap is not a hold: the legend stays on the newest bar.
    rig.press(at(0.4), { kind: 'touch' });
    rig.release(at(0.4), { kind: 'touch' });
    expect(words(rig)).toEqual(newest);
    rig.advance(1_000);
    rig.press(at(0.4), { kind: 'touch' });
    expect(words(rig)).toEqual(newest);
    rig.advance(VALUES_HOLD_MS);
    expect(words(rig)).toEqual(expected(rig.frame(), barAtX(at(0.4).x)));
    rig.dragTo(at(0.4), at(0.6), { kind: 'touch' });
    expect(words(rig)).toEqual(expected(rig.frame(), barAtX(at(0.6).x)));
    rig.release(at(0.6), { kind: 'touch' });
    expect(words(rig)).toEqual(newest);
  });

  it('follows another chart’s crosshair to the bar at its time', () => {
    const rig = appRig();
    rig.engine.showLinkedCrosshair(250 * HOUR + 1);
    expect(words(rig)).toEqual(expected(rig.frame(), 250));
  });

  it('takes the boxed readout’s place: no box at rest or under the crosshair', () => {
    const rig = appRig();
    const box = withOpacity(PALETTE.surface, READOUT_BOX_OPACITY);
    const boxes = (): number => overlay(rig).rects.filter((rect) => rect.fill === box).length;
    // Its rows lie on a faint wash of the chart's surface instead.
    const wash = withOpacity(PALETTE.surface, LEGEND_WASH_OPACITY);
    const washes = (): number => overlay(rig).rects.filter((rect) => rect.fill === wash).length;
    expect(boxes()).toBe(0);
    expect(washes()).toBeGreaterThan(0);
    hover(rig, 0.4);
    expect(boxes()).toBe(0);
    expect(washes()).toBeGreaterThan(0);
  });

  it('is not there on a chart made without it: the box shows under the crosshair only, as DegenView’s', () => {
    const rig = appRig(false);
    expect(legendTexts(rig)).toEqual([]);
    expect(overlay(rig).texts).toEqual([]);
    hover(rig, 0.4);
    expect(legendTexts(rig)).toEqual([]);
    const box = withOpacity(PALETTE.surface, READOUT_BOX_OPACITY);
    expect(overlay(rig).rects.filter((rect) => rect.fill === box)).toHaveLength(1);
  });

  it('stays on the newest bar under a cursor that names no bar', () => {
    const rig = appRig();
    rig.engine.setCursor('eraser');
    hover(rig, 0.4);
    const frame = rig.frame();
    expect(words(rig)).toEqual(expected(frame, barCount(frame.bars) - 1));
  });

  it('goes with the readout’s setting', () => {
    const rig = appRig();
    rig.engine.setCanvas({ ohlcReadout: false });
    expect(legendTexts(rig)).toEqual([]);
    hover(rig, 0.4);
    expect(legendTexts(rig)).toEqual([]);
  });

  it('sits in the plot’s top-left corner over the header, in the chart’s face at 11 pixels', () => {
    const rig = appRig();
    rig.engine.setTopInset(30);
    const { plot } = rig.frame();
    // The same corner at rest as under the crosshair.
    expect(legendTexts(rig)[0]?.y).toBe(plot.y + 6);
    hover(rig, 0.4);
    const texts = legendTexts(rig);
    const [title, ...rest] = texts;
    expect(title?.font).toBe(`600 11px ${PALETTE.fontFamily}`);
    expect(rest.every((text) => text.font === `11px ${PALETTE.fontFamily}`)).toBe(true);
    expect(title?.x).toBe(plot.x + 8);
    // The header the app draws goes under the legend's place, not over it.
    expect(title?.y).toBe(plot.y + 6);
    expect(texts.every((text) => text.baseline === 'top' && text.align === 'left')).toBe(true);
    // One row on a wide plot.
    expect(new Set(texts.map((text) => text.y)).size).toBe(1);
  });

  it('wraps to more rows on a phone’s plot, every part inside it', () => {
    const rig = appRig();
    rig.engine.resize({ cssWidth: 320, cssHeight: 480, dpr: 2 });
    const { plot } = rig.frame();
    hover(rig, 0.4);
    const texts = legendTexts(rig);
    const rows = [...new Set(texts.map((text) => text.y))];
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(3);
    for (const text of texts) {
      expect(text.x, text.text).toBeGreaterThanOrEqual(plot.x + 8);
      expect(text.x + text.text.length * 6.6, text.text).toBeLessThanOrEqual(plot.x + plot.width);
    }
    // The title leads the first row.
    expect(texts[0]?.text).toBe(TITLE);
    expect(texts[0]?.y).toBe(Math.min(...rows));
  });

  it('says where its place ends, under its wash to the pixel, and it stays as the crosshair moves', () => {
    const rig = appRig();
    const said: number[] = [];
    rig.engine.on('legendChanged', (event) => said.push(event.bottom));
    const wash = withOpacity(PALETTE.surface, LEGEND_WASH_OPACITY);
    const washes = overlay(rig).rects.filter((rect) => rect.fill === wash);
    expect(washes).toHaveLength(1);
    const bottom = Math.ceil(Math.max(...washes.map((rect) => rect.y + rect.height)));
    expect(rig.engine.legendBottom).toBe(bottom);
    expect(bottom).toBeGreaterThan(rig.frame().plot.y + 6);
    // The crosshair comes, changes bar, goes past the bars and leaves: no word of a change.
    hover(rig, 0.4);
    hover(rig, 0.6);
    hover(rig, 0.999);
    rig.send('leave', { x: -10, y: -10 });
    rig.paint();
    expect(rig.engine.legendBottom).toBe(bottom);
    expect(said).toEqual([]);
    // A place that ends inside a pixel ends at the next, so a header under it never covers the wash.
    rig.engine.setLegendBottom(40.25);
    expect(rig.engine.legendBottom).toBe(41);
    expect(said).toEqual([41]);
  });

  it('keeps more rows on a phone’s plot, and says so', () => {
    const rig = appRig();
    const said: number[] = [];
    rig.engine.on('legendChanged', (event) => said.push(event.bottom));
    const wide = rig.engine.legendBottom;
    rig.engine.resize({ cssWidth: 320, cssHeight: 480, dpr: 2 });
    rig.paint();
    expect(rig.engine.legendBottom).toBeGreaterThan(wide);
    expect(said).toEqual([rig.engine.legendBottom]);
    rig.engine.resize({ cssWidth: 1_200, cssHeight: 600, dpr: 1 });
    rig.paint();
    expect(said).toEqual([said[0], wide]);
  });

  it('keeps no place with the readout off, nor on a chart without a legend', () => {
    const rig = appRig();
    const said: number[] = [];
    rig.engine.on('legendChanged', (event) => said.push(event.bottom));
    rig.engine.setCanvas({ ohlcReadout: false });
    rig.paint();
    expect(rig.engine.legendBottom).toBe(0);
    expect(said).toEqual([0]);
    hover(rig, 0.4);
    expect(rig.engine.legendBottom).toBe(0);
    const bare = appRig(false);
    hover(bare, 0.4);
    expect(bare.engine.legendBottom).toBe(0);
  });

  it('takes no more rows under the crosshair than it keeps: the rest stay on its last', () => {
    const rig = appRig();
    const frame = rig.frame();
    const narrow = { x: 0, y: 0, width: 200, height: 300 };
    const rows = (maxRows?: number): number => {
      const ctx = new RecordingContext();
      paintLegend(ctx, narrow, frame, 250, {}, maxRows);
      const fonts = new Set([legendFont(frame, 'bar'), legendFont(frame, 'title')]);
      const texts = gather(ctx.displayList()).texts.filter((text) => fonts.has(text.font));
      return new Set(texts.map((text) => text.y)).size;
    };
    expect(rows()).toBeGreaterThan(2);
    expect(rows(2)).toBe(2);
    expect(rows(1)).toBe(1);
  });

  it('keeps to its rows under the crosshair on a bar whose values are wider than the newest’s', () => {
    const bars = series(300);
    const wide = 250;
    // Bar 250 is far from the rest: its prices and its volume take more room than the newest's.
    bars.set(
      [1_234_567.5, 1_234_570.5, 1_234_560.5, 1_234_568.5, 987_654_321],
      wide * BAR_STRIDE + BAR_FIELDS.indexOf('open'),
    );
    const rig = new Rig();
    rig.engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
    rig.engine.setBars(bars);
    attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now, legend: true });
    rig.paint();
    const rowsOf = (index: number): number => {
      const ctx = new RecordingContext();
      const frame = rig.frame();
      paintLegend(ctx, frame.plot, frame, index);
      const fonts = new Set([legendFont(frame, 'bar'), legendFont(frame, 'title')]);
      return new Set(
        gather(ctx.displayList())
          .texts.filter((t) => fonts.has(t.font))
          .map((t) => t.y),
      ).size;
    };
    // A width where the newest bar's values take one row less than bar 250's.
    let found = false;
    for (let width = 300; width <= 1_400 && !found; width += 10) {
      rig.engine.resize({ cssWidth: width, cssHeight: 600, dpr: 1 });
      // The last 120 bars in view, so bar 250 is in it at every width.
      rig.engine.setViewport({ visibleBars: 120, rightOffset: 0 });
      rig.paint();
      found = rowsOf(wide) > rowsOf(barCount(rig.frame().bars) - 1);
    }
    expect(found).toBe(true);
    const kept = rowsOf(barCount(rig.frame().bars) - 1);
    const { plot, window } = rig.frame();
    expect(wide).toBeGreaterThanOrEqual(window.start);
    const x = plot.x + (wide - window.start + window.lead + 0.5) * window.slotWidth;
    rig.send('move', { x, y: plot.y + plot.height / 2 });
    const rows = new Set(legendTexts(rig).map((text) => text.y));
    expect(legendTexts(rig).some((text) => text.text === 'O ')).toBe(true);
    expect(rows.size).toBe(kept);
  });

  it('prints names in the quiet ink, the market in the text’s, and values in the bar’s colour', () => {
    const rig = appRig();
    const index = hover(rig, 0.4);
    const frame = rig.frame();
    const bar = barAt(frame.bars, index);
    const before = barAt(frame.bars, index - 1);
    if (bar === null || before === null) throw new Error('no such bar');
    const texts = legendTexts(rig);
    const ink = (text: string) => texts.find((each) => each.text === text)?.color;
    expect(ink(TITLE)).toBe(PALETTE.text);
    for (const label of ['O ', 'H ', 'L ', 'C ', 'Vol ', 'Chg ']) {
      expect(ink(label), label).toBe(PALETTE.textSecondary);
    }
    // On the dark surface the candles' own colours read as text: they are used as they are.
    expect(ink(frame.format.price(bar.close))).toBe(bar.close >= bar.open ? UP : DOWN);
    expect(ink(legendChange(bar, before.close)?.text ?? '')).toBe(
      bar.close >= before.close ? UP : DOWN,
    );
  });

  it('takes the chart’s own background and axis ink where the chart sets them', () => {
    const rig = appRig();
    rig.engine.setCanvas({
      background: { solid: 0x101820ff },
      scales: { textColor: 0xc0c8d0ff },
    });
    hover(rig, 0.4);
    const drawn = overlay(rig);
    expect(
      drawn.rects.filter((rect) => rect.fill === withOpacity('#101820', LEGEND_WASH_OPACITY))
        .length,
    ).toBeGreaterThan(0);
    expect(legendTexts(rig).find((text) => text.text === 'O ')?.color).toBe('#c0c8d0');
  });

  it('prints up and down in shades that read on a light background: 4.5:1 or better', () => {
    const rig = appRig();
    rig.engine.setPalette({ ...PALETTE, surface: '#ffffff', text: '#1d1d1f' });
    const frame = rig.frame();
    // The bar's values in its colour (every test bar closes above its open), and the change in up
    // or down by its own sign.
    const seen = new Set<string>();
    for (const fraction of [0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) {
      const index = hover(rig, fraction);
      const bar = barAt(frame.bars, index);
      const before = barAt(frame.bars, index - 1);
      if (bar === null || before === null) throw new Error('no such bar');
      const change = legendChange(bar, before.close);
      const texts = legendTexts(rig);
      const close = String(
        texts.find((text) => text.text === frame.format.price(bar.close))?.color,
      );
      const changed = String(texts.find((text) => text.text === change?.text)?.color);
      seen.add(change?.rising === true ? 'up' : 'down');
      for (const color of [close, changed]) {
        expect(contrast(color, '#ffffff'), `${color} on white`).toBeGreaterThanOrEqual(4.5);
        expect([UP, DOWN]).not.toContain(color);
      }
      // Still the colour it stands for: more green than red for up, more red than green for down.
      const [red = 0, green = 0] = (changed.match(/\d+/g) ?? []).map(Number);
      expect(green > red, changed).toBe(change?.rising === true);
    }
    expect([...seen].sort()).toEqual(['down', 'up']);
    // The candles' own green would be 2:1 there.
    expect(contrast(UP, '#ffffff')).toBeLessThan(2.1);
  });

  it('keeps the compared markets’ card under it', () => {
    const rig = appRig();
    const bars = new Float64Array(series(300));
    rig.engine.setOverlays([
      {
        overlay: {
          id: 'ETHUSDT',
          market: { source: 'binance', symbol: 'ETHUSDT' },
          color: 0xff9f0aff,
          visible: true,
          scale: { kind: 'main' },
          dash: 'solid',
          width: 2,
          source: 'close',
          showLabel: true,
        },
        bars,
      },
    ]);
    hover(rig, 0.4);
    const drawn = overlay(rig);
    const card = drawn.rects.find(
      (rect) => rect.fill === withOpacity(PALETTE.surface, READOUT_BOX_OPACITY),
    );
    const legendBottom = Math.max(...legendTexts(rig).map((text) => text.y + 11));
    expect(card).toBeDefined();
    expect(card?.y ?? 0).toBeGreaterThanOrEqual(legendBottom);
    // And under the app's header, which sits under the legend's place.
    rig.engine.setTopInset(rig.engine.legendBottom + 40);
    hover(rig, 0.45);
    const under = overlay(rig).rects.find(
      (rect) => rect.fill === withOpacity(PALETTE.surface, READOUT_BOX_OPACITY),
    );
    expect(under?.y ?? 0).toBeGreaterThanOrEqual(rig.engine.legendBottom + 40);
  });
});
