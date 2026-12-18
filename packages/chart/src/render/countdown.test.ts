// The countdown to the forming candle's close on the injected wall clock: its text at several
// timeframes and moments, one repaint a second, the quiet tag it is drawn as, where it goes when a
// compared market's tag is in its place, and every case it hides in.
import { upDownColors } from '@md/core/chart/kind';
import type { Timeframe } from '@md/protocol/base';
import { BAR_STRIDE } from '@md/protocol/base';
import type { ChartType } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import type { DisplayOp } from '../api/index.ts';
import { gather, PALETTE, paintAll, testEngine } from '../engine/testing.ts';
import { attachOverlays } from '../overlay/index.ts';
import { compareList } from '../overlay/testing.ts';
import { attachSeries } from '../series/index.ts';
import { fontPixels, packedCss, readableOn, themeMetrics } from '../theme/index.ts';
import {
  barCountdown,
  countdownFont,
  countdownPlace,
  countdownText,
  lastPriceBand,
  tabularRun,
} from './countdown.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Monday, 2026-11-23 00:00 UTC. */
const MONDAY = Date.parse('2026-11-23T00:00:00Z');

/** Bars of `spacing` from `first`, the last `opensAt`, rising by one. */
function candles(count: number, spacing: number, opensAt: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const open = opensAt - (count - 1 - index) * spacing;
    const close = 100 + index;
    block.set(
      [open, open + spacing - 1, close - 1, close + 1, close - 2, close, 1],
      index * BAR_STRIDE,
    );
  }
  return block;
}

function at(
  timeframe: Timeframe,
  opensAt: number,
  nowMs: number,
  chartType: ChartType = 'candles',
) {
  return barCountdown({
    shown: true,
    chartType,
    market: { market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe },
    candles: candles(3, MINUTE, opensAt),
    nowMs,
  });
}

describe('the countdown’s text', () => {
  it('writes seconds, minutes and seconds, then hours and minutes, then days and hours', () => {
    expect(countdownText(59 * SECOND)).toBe('59');
    expect(countdownText(59 * SECOND + 999)).toBe('59');
    expect(countdownText(999)).toBe('0');
    expect(countdownText(MINUTE)).toBe('1:00');
    expect(countdownText(4 * MINUTE + 59 * SECOND + 500)).toBe('4:59');
    expect(countdownText(HOUR - 1)).toBe('59:59');
    // From an hour, never a time of day: hours and minutes, then days and hours.
    expect(countdownText(HOUR)).toBe('1h 00m');
    expect(countdownText(HOUR + 4 * MINUTE + 59 * SECOND)).toBe('1h 04m');
    expect(countdownText(20 * HOUR + 51 * MINUTE + 13 * SECOND)).toBe('20h 51m');
    expect(countdownText(DAY - 1)).toBe('23h 59m');
    expect(countdownText(DAY)).toBe('1d 00h');
    expect(countdownText(3 * DAY + 4 * HOUR + 5 * MINUTE + 59 * SECOND)).toBe('3d 04h');
    expect(countdownText(-5)).toBe('0');
  });

  it('counts down to the close of the candle of each timeframe', () => {
    const second = MONDAY + SECOND;
    expect(at('1m', MONDAY, second)?.text).toBe('59');
    expect(at('5m', MONDAY, second)?.text).toBe('4:59');
    expect(at('1h', MONDAY, MONDAY + 55 * MINUTE + SECOND)?.text).toBe('4:59');
    expect(at('4h', MONDAY, second)?.text).toBe('3h 59m');
    expect(at('1D', MONDAY, second)?.text).toBe('23h 59m');
    expect(at('1W', MONDAY, second)?.text).toBe('6d 23h');
    // November 2026 has 30 days: the month's candle from the 1st closes on December 1st.
    const november = Date.parse('2026-11-01T00:00:00Z');
    expect(at('1M', november, MONDAY + 19 * HOUR + 54 * MINUTE)?.text).toBe('7d 04h');
  });

  it('says when it is looked at next: every second under an hour, every minute from an hour', () => {
    expect(at('1m', MONDAY, MONDAY + 1_250)?.changesIn).toBe(751);
    expect(at('1m', MONDAY, MONDAY + 2 * SECOND)?.changesIn).toBe(1);
    // 59:30 left: still by the second.
    expect(at('1h', MONDAY, MONDAY + 30 * SECOND + 250)?.changesIn).toBe(751);
    // 3h 59m 30s left: at the next whole minute, when 3h 59m becomes 3h 58m.
    expect(at('4h', MONDAY, MONDAY + 30 * SECOND)?.changesIn).toBe(30 * SECOND + 1);
    expect(at('1W', MONDAY, MONDAY + 30 * SECOND)?.changesIn).toBe(30 * SECOND + 1);
  });

  it('hides on a price-based type, with no forming candle, or when the app turns it off', () => {
    expect(at('1m', MONDAY, MONDAY + 30 * SECOND, 'renko')).toBeNull();
    expect(at('1m', MONDAY, MONDAY + 30 * SECOND, 'line_break')).toBeNull();
    expect(at('1m', MONDAY, MONDAY + 30 * SECOND, 'heikin_ashi')?.text).toBe('30');
    // The newest candle closed, and the next has not come.
    expect(at('1m', MONDAY, MONDAY + MINUTE)).toBeNull();
    expect(at('1m', MONDAY, MONDAY + 5 * MINUTE)).toBeNull();
    const off = { chartType: 'candles' as const, candles: candles(3, MINUTE, MONDAY) };
    const market = { market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' } as const;
    expect(barCountdown({ ...off, shown: false, market, nowMs: MONDAY })).toBeNull();
    expect(barCountdown({ ...off, shown: true, market: null, nowMs: MONDAY })).toBeNull();
    expect(
      barCountdown({ ...off, shown: true, market, candles: new Float64Array(), nowMs: MONDAY }),
    ).toBeNull();
  });
});

describe('the countdown on the chart', () => {
  function chart(clock: { now: number }) {
    const engine = testEngine({ wallClock: () => clock.now });
    attachSeries(engine);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' });
    engine.setBars(candles(30, MINUTE, MONDAY));
    engine.setBarCountdown(true);
    return engine;
  }

  /** The rectangles stroked on the price axis (from `axisX` right), with their stroke. */
  function strokedRects(list: readonly DisplayOp[], axisX: number) {
    const out: { x: number; y: number; width: number; height: number; color: unknown }[] = [];
    let stroke: unknown = '#000000';
    const saved: unknown[] = [];
    for (const op of list) {
      if (op.op === 'set' && op.prop === 'strokeStyle') stroke = op.value;
      else if (op.op === 'save') saved.push(stroke);
      else if (op.op === 'restore') stroke = saved.pop() ?? stroke;
      else if (op.op === 'strokeRect') {
        const [x, y, width, height] = op.args.map(Number);
        if ((x ?? 0) >= axisX) {
          out.push({ x: x ?? 0, y: y ?? 0, width: width ?? 0, height: height ?? 0, color: stroke });
        }
      }
    }
    return out;
  }

  it('R13: is a quiet tag of its own under the price tag: a gap, an outline, a smaller font', () => {
    const clock = { now: MONDAY + 15 * SECOND };
    const engine = chart(clock);
    const list = paintAll(engine).scene.displayList();
    const drawn = gather(list);
    const frame = engine.frame();
    const { priceAxis, theme } = frame;
    const half = themeMetrics(theme).tagHalfHeight;
    const tagText = drawn.texts.find((text) => text.text === frame.format.tag(129));
    const tag = drawn.rects.find(
      (rect) => rect.x === priceAxis.x + 3 && Math.abs(rect.y + half - (tagText?.y ?? 0)) < 1e-9,
    );
    const countdown = drawn.texts.find((text) => text.text === '45');
    const [outline] = strokedRects(list, priceAxis.x);
    if (tagText === undefined || tag === undefined || countdown === undefined) {
      throw new Error('the tag and the countdown are drawn');
    }
    if (outline === undefined) throw new Error('the countdown is an outline');
    // The price tag as it was: filled, white text, the axis' width.
    expect(tag.width).toBe(priceAxis.width - 6);
    expect(tagText.color).toBe('#ffffff');
    // The countdown: two pixels under it, an outline in the tag's colour round text in it.
    expect(outline.y - (tag.y + tag.height)).toBeGreaterThanOrEqual(2);
    expect(outline.y - (tag.y + tag.height)).toBeLessThan(3);
    expect(outline.color).toBe(tag.fill);
    expect(countdown.color).toBe(tag.fill);
    // Smaller: 85 % of the price tag's text, in whole pixels.
    expect(countdown.font).toBe(countdownFont(theme.priceFont));
    expect(fontPixels(countdown.font)).toBe(Math.round(fontPixels(theme.priceFont) * 0.85));
    // Its left edge is the price tag's; it is as wide as its text and its padding, not the axis.
    expect(Math.abs(outline.x - tag.x)).toBeLessThanOrEqual(0.5);
    expect(outline.width).toBeLessThan(tag.width);
    // Its box is the axis' background inside the outline.
    expect(drawn.rects.find((rect) => rect.x === outline.x && rect.y === outline.y)?.fill).toBe(
      theme.background.top,
    );
    // Its text sits in the middle of the box.
    expect(Math.abs(countdown.y - (outline.y + outline.height / 2))).toBeLessThanOrEqual(0.5);
  });

  it('is written and outlined in a shade of the tag’s colour that reads on a light axis', () => {
    const engine = chart({ now: MONDAY + 15 * SECOND });
    engine.setPalette({ ...PALETTE, surface: '#ffffff' });
    const list = paintAll(engine).scene.displayList();
    const frame = engine.frame();
    const countdown = gather(list).texts.find((text) => text.text === '45');
    const [outline] = strokedRects(list, frame.priceAxis.x);
    const tint = countdownPlace(frame)?.tint;
    // The tag is filled with the candles' green, 2:1 on white; the countdown is a darker green.
    expect(tint).toBe(readableOn(frame.theme.up, '#ffffff'));
    expect(tint).not.toBe(frame.theme.up);
    expect(countdown?.color).toBe(tint);
    expect(outline?.color).toBe(tint);
    // Over a gradient it reads on both of its ends: the darker one asks for a darker shade.
    engine.setCanvas({ background: { mode: 'gradient', top: 0xffffffff, bottom: 0xc8ccd4ff } });
    const graded = countdownPlace(engine.frame())?.tint;
    expect(graded).toBe(readableOn(frame.theme.up, '#ffffff', '#c8ccd4'));
    expect(graded).not.toBe(tint);
  });

  it('R13: an axis label it would touch gives way to it, whole; the others stay', () => {
    const engine = chart({ now: MONDAY + 15 * SECOND });
    // A last price between round ones, so a tick can sit just under its tag.
    const bars = candles(30, MINUTE, MONDAY);
    bars[29 * BAR_STRIDE + 5] = 128.3;
    engine.setBars(bars);
    // Ranges until a tick's label lands on the countdown's row.
    for (let span = 1; span < 30; span += 0.1) {
      const minimum = 128.3 - span * 0.6;
      engine.setViewport({ priceRange: { minimum, maximum: minimum + span } });
      const place = countdownPlace(engine.frame());
      const frame = engine.frame();
      const reach = fontPixels(frame.theme.priceFont) / 2;
      const ticks = frame.scale?.ticks ?? [];
      const touched = ticks.filter((tick) => {
        const y = frame.projection.y(tick.value);
        return place !== null && y + reach > place.top && y - reach < place.top + place.height;
      });
      if (touched.length === 0) continue;
      const texts = gather(paintAll(engine).scene.displayList()).texts.map((text) => text.text);
      for (const tick of touched) expect(texts).not.toContain(tick.label);
      const shown = ticks.filter((tick) => !touched.includes(tick));
      expect(shown.length).toBeGreaterThan(0);
      for (const tick of shown) expect(texts).toContain(tick.label);
      return;
    }
    throw new Error('no label landed on the countdown');
  });

  it('R13: a label whose glyphs reach the countdown gives way, though its centre is outside it', () => {
    const engine = chart({ now: MONDAY + 15 * SECOND });
    const bars = candles(30, MINUTE, MONDAY);
    /**
     * The texts drawn once a last price between round ones and a range put a tick where `where`
     * says, and that tick's label.
     */
    const landing = (where: (y: number, top: number, bottom: number, reach: number) => boolean) => {
      for (const last of [128.3, 128.05]) {
        bars[29 * BAR_STRIDE + 5] = last;
        engine.setBars(bars);
        for (let span = 1; span < 30; span += 0.01) {
          const minimum = last - span * 0.6;
          engine.setViewport({ priceRange: { minimum, maximum: minimum + span } });
          const frame = engine.frame();
          const place = countdownPlace(frame);
          if (place === null) continue;
          const reach = fontPixels(frame.theme.priceFont) / 2;
          const tick = frame.scale?.ticks.find((each) =>
            where(frame.projection.y(each.value), place.top, place.top + place.height, reach),
          );
          if (tick === undefined) continue;
          const drawn = gather(paintAll(engine).scene.displayList());
          return { label: tick.label, texts: drawn.texts.map((text) => text.text) };
        }
      }
      throw new Error('no range put a tick there');
    };
    // Its centre over the countdown's top, its lower glyphs on it: left out.
    const overTop = landing((y, top, _bottom, reach) => y < top && y + reach > top);
    expect(overTop.texts).not.toContain(overTop.label);
    // Its centre under the countdown's foot, its upper glyphs on it: left out.
    const underFoot = landing((y, _top, bottom, reach) => y > bottom && y - reach < bottom);
    expect(underFoot.texts).not.toContain(underFoot.label);
    // Just clear of it, above and below: kept.
    const clearAbove = landing((y, top, _bottom, reach) => y + reach <= top && y + reach > top - 2);
    expect(clearAbove.texts).toContain(clearAbove.label);
    const clearBelow = landing(
      (y, _top, bottom, reach) => y - reach >= bottom && y - reach < bottom + 2,
    );
    expect(clearBelow.texts).toContain(clearBelow.label);
  });

  it('R13: takes the down colour, as the price tag does, while the newest candle falls', () => {
    const colours = (falling: boolean) => {
      const engine = chart({ now: MONDAY + 15 * SECOND });
      const bars = candles(30, MINUTE, MONDAY);
      // The newest candle opens over its close of 129.
      if (falling) bars[29 * BAR_STRIDE + 2] = 131;
      engine.setBars(bars);
      const list = paintAll(engine).scene.displayList();
      const { priceAxis } = engine.frame();
      const text = gather(list).texts.find((each) => each.text === '45');
      return { outline: strokedRects(list, priceAxis.x)[0]?.color, text: text?.color };
    };
    const up = colours(false);
    const down = colours(true);
    expect(down.outline).toBe(down.text);
    expect(down.outline).toBe(packedCss(upDownColors('candles')[1]));
    expect(up.outline).toBe(packedCss(upDownColors('candles')[0]));
    expect(down.outline).not.toBe(up.outline);
  });

  it('R13: grows with its text: 45 is narrower than 4:45', () => {
    const outlineWidth = (now: number, timeframe: Timeframe) => {
      const engine = testEngine({ wallClock: () => now });
      attachSeries(engine);
      engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe });
      engine.setBars(candles(30, MINUTE, MONDAY));
      engine.setBarCountdown(true);
      const list = paintAll(engine).scene.displayList();
      return strokedRects(list, engine.frame().priceAxis.x).at(-1)?.width ?? 0;
    };
    expect(outlineWidth(MONDAY + 15 * SECOND, '5m')).toBeGreaterThan(
      outlineWidth(MONDAY + 15 * SECOND, '1m'),
    );
  });

  it('R13: sets its digits in cells as wide as the widest, so a tick moves no glyph', () => {
    // A font whose 1 is narrow: 4:51 and 4:59 take the same room, each digit in its cell.
    const measure = (text: string) =>
      [...text].reduce((sum, char) => sum + (char === '1' ? 3 : char === ':' ? 2 : 6), 0);
    const ones = tabularRun('4:51', measure);
    const nines = tabularRun('4:59', measure);
    expect(ones.width).toBe(nines.width);
    expect(ones.glyphs.map((glyph) => glyph.x)).toEqual([0, 6, 8, 15.5]);
    expect(nines.glyphs.map((glyph) => glyph.x)).toEqual([0, 6, 8, 14]);
    // Digits of one width already: one run, as the font sets it.
    expect(tabularRun('4:51', (text) => text.length * 6)).toEqual({
      glyphs: [{ text: '4:51', x: 0 }],
      width: 24,
    });
  });

  it('R13: gives way to a compared market’s tag where it would go, above the price tag', () => {
    const clock = { now: MONDAY + 15 * SECOND };
    const engine = chart(clock);
    attachOverlays(engine);
    const list = compareList(['ETHUSDT']);
    engine.setOverlayList(list);
    const id = list[0]?.id ?? '';
    // ETH's line as BTC's but for a last value just under BTC's last price: its tag steps off the
    // price tag, downwards, where the countdown would go.
    const eth = candles(30, MINUTE, MONDAY);
    eth[29 * BAR_STRIDE + 5] = 128.9;
    engine.overlayBars(id).setBars(eth);
    const tagY = engine.frame().projection.y(129);
    const drawn = paintAll(engine).scene.displayList();
    const outline = strokedRects(drawn, engine.frame().priceAxis.x).at(-1);
    expect(gather(drawn).texts.map((text) => text.text)).toContain('45');
    expect((outline?.y ?? 0) + (outline?.height ?? 0)).toBeLessThan(tagY);

    // A second market's tag above the price tag too: no room either side, no countdown.
    const both = compareList(['ETHUSDT', 'SOLUSDT']);
    engine.setOverlayList(both);
    const sol = candles(30, MINUTE, MONDAY);
    sol[29 * BAR_STRIDE + 5] = 129.1;
    engine.overlayBars(both[0]?.id ?? '').setBars(eth);
    engine.overlayBars(both[1]?.id ?? '').setBars(sol);
    expect(
      gather(paintAll(engine).scene.displayList()).texts.map((text) => text.text),
    ).not.toContain('45');
  });

  it('R13: near the plot’s foot, goes above the price tag, inside the plot', () => {
    const engine = chart({ now: MONDAY + 15 * SECOND });
    // The last price, 129, a few pixels over the plot's bottom edge.
    engine.setViewport({ priceRange: { minimum: 128.9, maximum: 140 } });
    const frame = engine.frame();
    const tagY = frame.projection.y(129);
    expect(frame.plot.y + frame.plot.height - tagY).toBeLessThan(10);
    const outline = strokedRects(paintAll(engine).scene.displayList(), frame.priceAxis.x).at(-1);
    expect((outline?.y ?? 0) + (outline?.height ?? 0)).toBeLessThan(tagY);
  });

  it('repaints once a second on the wall clock, and says when next', () => {
    const clock = { now: MONDAY + 10 * SECOND + 400 };
    const engine = chart(clock);
    paintAll(engine);
    expect(engine.clockDelay()).toBe(601);
    let repaints = 0;
    for (let step = 0; step < 30; step += 1) {
      clock.now += 100;
      if (engine.checkClock()) {
        repaints += 1;
        expect(engine.needsFrame()).toBe(true);
        paintAll(engine);
      }
    }
    // Three seconds passed: 48, 47 and 46 came.
    expect(repaints).toBe(3);
    expect(gather(paintAll(engine).scene.displayList()).texts.map((t) => t.text)).toContain('46');
  });

  it('shows nothing once it is turned off, on a price-based type, or once the candle closed', () => {
    const clock = { now: MONDAY + 15 * SECOND };
    const texts = (engine: ReturnType<typeof chart>) =>
      gather(paintAll(engine).scene.displayList()).texts.map((text) => text.text);
    const off = chart(clock);
    off.setBarCountdown(false);
    expect(texts(off)).not.toContain('45');
    expect(off.clockDelay()).toBeNull();
    const renko = chart(clock);
    renko.setChartType('renko');
    expect(texts(renko)).not.toContain('45');
    expect(renko.clockDelay()).toBeNull();
    const closed = chart({ now: MONDAY + MINUTE });
    expect(closed.clockDelay()).toBeNull();
    expect(closed.checkClock()).toBe(false);
  });

  it('says what of the price axis the last-price tag and the countdown take, for drawings to clear', () => {
    const engine = chart({ now: MONDAY + 15 * SECOND });
    const frame = engine.frame();
    const band = lastPriceBand(frame);
    const place = countdownPlace(frame);
    if (band === null || place === null) throw new Error('Expected the tag and the countdown');
    const { tagHalfHeight: half } = themeMetrics(frame.theme);
    const last = frame.candles[29 * BAR_STRIDE + 5] ?? Number.NaN;
    expect(band.y).toBeCloseTo(frame.projection.y(last), 6);
    expect(band.top).toBeCloseTo(Math.min(band.y - half, place.top), 6);
    expect(band.bottom).toBeCloseTo(place.top + place.height, 6);
    expect(band.bottom).toBeGreaterThan(band.y + half);

    // Without the countdown, the tag alone; with the last price out of view, nothing.
    engine.setBarCountdown(false);
    expect(lastPriceBand(engine.frame())).toEqual({
      y: band.y,
      top: band.y - half,
      bottom: band.y + half,
    });
    engine.setViewport({ priceRange: { minimum: last + 50, maximum: last + 60 } });
    expect(lastPriceBand(engine.frame())).toBeNull();
  });
});

describe('the second charts review', () => {
  const HOUR = 60 * MINUTE;
  const at = (source: 'polymarket' | 'kalshi' | 'frankfurter', timeframe: Timeframe) =>
    barCountdown({
      shown: true,
      chartType: 'line',
      market: { market: { source, symbol: 'X' }, timeframe },
      candles: candles(3, HOUR, MONDAY + 10 * HOUR),
      nowMs: MONDAY + 10 * HOUR + 47 * MINUTE + 30 * SECOND,
    });

  it('R13: a market drawn as a line has no candle to close, and no countdown', () => {
    expect(at('polymarket', '1h')).toBeNull();
    expect(at('kalshi', '1h')).toBeNull();
    expect(at('frankfurter', '1D')).toBeNull();
    // The same candles of an exchange count down.
    const exchange = barCountdown({
      shown: true,
      chartType: 'candles',
      market: { market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' },
      candles: candles(3, HOUR, MONDAY + 10 * HOUR),
      nowMs: MONDAY + 10 * HOUR + 47 * MINUTE + 30 * SECOND,
    });
    expect(exchange?.text).toBe('12:30');
  });

  it('R16: no countdown while the last price is out of view', () => {
    const engine = testEngine({ wallClock: () => MONDAY + 15 * SECOND });
    attachSeries(engine);
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1m' });
    engine.setBars(candles(30, MINUTE, MONDAY));
    engine.setBarCountdown(true);
    const texts = () => gather(paintAll(engine).scene.displayList()).texts.map((text) => text.text);
    expect(texts()).toContain('45');
    // The price range dragged far above the last price: it and its countdown are out of view.
    engine.setViewport({ priceRange: { minimum: 10_000, maximum: 20_000 } });
    expect(texts()).not.toContain('45');
    engine.setViewport({ priceRange: { minimum: 1, maximum: 2 } });
    expect(texts()).not.toContain('45');
    // Just under the plot's foot, where there would be room for it above: still none.
    engine.setViewport({ priceRange: { minimum: 129.05, maximum: 140 } });
    const { plot, projection } = engine.frame();
    expect(projection.y(129)).toBeGreaterThan(plot.y + plot.height);
    expect(texts()).not.toContain('45');
  });
});
