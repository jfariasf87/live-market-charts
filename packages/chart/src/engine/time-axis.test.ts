// The time axis on round times of the chart's time zone (New York, with its daylight saving, and
// Kolkata, half an hour off the hour), the chart's own times written in it, the zone's name in the
// axis' corner, and the candles staying where the exchange cut them.
import { zoneClock } from '@md/core/format';
import { BAR_STRIDE } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { fixedMeasure, gather, paintAll, testEngine } from './testing.ts';
import { timeAxisTicks } from './time-axis.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `count` bars `spacing` apart from `first`, each closing a millisecond before the next opens. */
function bars(first: number, count: number, spacing: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const open = first + index * spacing;
    block.set([open, open + spacing - 1, 100, 101, 99, 100, 1], index * BAR_STRIDE);
  }
  return block;
}

/** Each tick as `bar zoned-time label`, the bars from `start` in view, `slot` px each. */
function ticks(block: Float64Array, zone: string, slot: number, start = 0): string[] {
  const clock = zoneClock(zone);
  return timeAxisTicks({
    bars: block,
    start,
    end: block.length / BAR_STRIDE,
    slotWidth: slot,
    labelWidth: 60,
    clock,
  }).map((tick) => {
    const time = clock.timestamp(block[tick.value * BAR_STRIDE] ?? 0);
    return `${tick.value} ${time} ${tick.label}`;
  });
}

const NOV_23 = Date.parse('2026-11-23T00:00:00Z');

describe('the time axis on a time zone’s round times', () => {
  it('puts hourly ticks on New York’s midnight and round hours', () => {
    // 20 px a bar: labels 100 px apart are 5 bars, so a tick every 6 hours.
    expect(ticks(bars(NOV_23, 48, HOUR), 'America/New_York', 20)).toEqual([
      '5 2026-11-23 00:00 11-23',
      '11 2026-11-23 06:00 06:00',
      '17 2026-11-23 12:00 12:00',
      '23 2026-11-23 18:00 18:00',
      '29 2026-11-24 00:00 11-24',
      '35 2026-11-24 06:00 06:00',
      '41 2026-11-24 12:00 12:00',
      '47 2026-11-24 18:00 18:00',
    ]);
    // 6 px a bar: 17 bars, so one a day, at midnight.
    expect(ticks(bars(NOV_23, 48, HOUR), 'America/New_York', 6)).toEqual([
      '5 2026-11-23 00:00 11-23',
      '29 2026-11-24 00:00 11-24',
    ]);
    // The same bars in UTC tick at UTC's midnight.
    expect(ticks(bars(NOV_23, 48, HOUR), 'UTC', 6)).toEqual([
      '0 2026-11-23 00:00 11-23',
      '24 2026-11-24 00:00 11-24',
    ]);
  });

  it('ticks Kolkata’s half-hour bars at the first bar of each period, and its quarters on the hour', () => {
    // Hourly bars open at :30 in Kolkata: each tick is the first bar of its six hours.
    expect(ticks(bars(NOV_23, 48, HOUR), 'Asia/Kolkata', 20)).toEqual([
      '1 2026-11-23 06:30 06:30',
      '7 2026-11-23 12:30 12:30',
      '13 2026-11-23 18:30 18:30',
      '19 2026-11-24 00:30 11-24',
      '25 2026-11-24 06:30 06:30',
      '31 2026-11-24 12:30 12:30',
      '37 2026-11-24 18:30 18:30',
      '43 2026-11-25 00:30 11-25',
    ]);
    // Fifteen-minute bars from 23:30 reach its midnight and round hours.
    expect(ticks(bars(NOV_23 - 6 * HOUR, 96, 15 * MINUTE), 'Asia/Kolkata', 6)).toEqual([
      '2 2026-11-23 00:00 11-23',
      '26 2026-11-23 06:00 06:00',
      '50 2026-11-23 12:00 12:00',
      '74 2026-11-23 18:00 18:00',
    ]);
  });

  it('keeps its ticks on the hour through the days daylight saving changes', () => {
    // 2026-03-08: 02:00 never comes; midnight and 06:00 are five bars apart.
    expect(
      ticks(bars(Date.parse('2026-03-07T12:00:00Z'), 48, HOUR), 'America/New_York', 20),
    ).toEqual([
      '5 2026-03-07 12:00 12:00',
      '11 2026-03-07 18:00 18:00',
      '17 2026-03-08 00:00 03-08',
      '22 2026-03-08 06:00 06:00',
      '28 2026-03-08 12:00 12:00',
      '34 2026-03-08 18:00 18:00',
      '40 2026-03-09 00:00 03-09',
      '46 2026-03-09 06:00 06:00',
    ]);
    // 2026-11-01: 01:00 comes twice; the month starts at its midnight.
    expect(
      ticks(bars(Date.parse('2026-10-31T12:00:00Z'), 48, HOUR), 'America/New_York', 20),
    ).toEqual([
      '4 2026-10-31 12:00 12:00',
      '10 2026-10-31 18:00 18:00',
      '16 2026-11-01 00:00 2026-11',
      '23 2026-11-01 06:00 06:00',
      '29 2026-11-01 12:00 12:00',
      '35 2026-11-01 18:00 18:00',
      '41 2026-11-02 00:00 11-02',
      '47 2026-11-02 06:00 06:00',
    ]);
  });

  it('labels a tick by the largest unit starting there, and a panned view keeps its ticks', () => {
    const daily = bars(Date.parse('2026-01-01T00:00:00Z'), 400, DAY);
    expect(ticks(daily, 'UTC', 6).slice(0, 3)).toEqual([
      '0 2026-01-01 00:00 2026',
      '31 2026-02-01 00:00 2026-02',
      '59 2026-03-01 00:00 2026-03',
    ]);
    expect(ticks(daily, 'UTC', 6).at(-2)).toBe('365 2027-01-01 00:00 2027');
    // Panned so the view starts inside February: March still stands on bar 59.
    expect(ticks(daily, 'UTC', 6, 40)[0]).toBe('59 2026-03-01 00:00 2026-03');
    // A first bar inside a period is not a tick.
    expect(ticks(bars(NOV_23 + 30 * MINUTE, 3, HOUR), 'UTC', 200)).toEqual([
      '1 2026-11-23 01:30 01:30',
      '2 2026-11-23 02:30 02:30',
    ]);
  });

  it('keeps the tick of the larger unit where two come together', () => {
    // Weeks of a month start on its 1st, 8th, 15th, 22nd and 29th: the 29th of November is two
    // days before December, which takes its place.
    const daily = bars(Date.parse('2026-11-20T00:00:00Z'), 42, DAY);
    expect(ticks(daily, 'UTC', 20)).toEqual([
      '2 2026-11-22 00:00 11-22',
      '11 2026-12-01 00:00 2026-12',
      '18 2026-12-08 00:00 12-08',
      '25 2026-12-15 00:00 12-15',
      '32 2026-12-22 00:00 12-22',
      '39 2026-12-29 00:00 12-29',
    ]);
  });
});

describe('a chart in a time zone', () => {
  function chart(zone: string | null, timeframe: '1h' | '1D' = '1h') {
    const engine = testEngine({ wallClock: () => Date.parse('2026-11-24T12:00:00Z') });
    engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe });
    engine.setBars(bars(NOV_23, 48, timeframe === '1h' ? HOUR : DAY));
    if (zone !== null) engine.setTimeZone(zone);
    return engine;
  }

  it('writes its times in the zone it is set to, and in UTC until it is', () => {
    const moment = Date.parse('2026-11-23T05:30:00Z');
    expect(chart(null).frame().timeZone.timestamp(moment)).toBe('2026-11-23 05:30');
    expect(chart(null).frame().timeZone.name).toBe('UTC');
    const york = chart('America/New_York').frame();
    expect(york.timeZone.timestamp(moment)).toBe('2026-11-23 00:30');
    expect(york.format.time(moment)).toBe('11-23 00:30');
    expect(york.timeZone).toMatchObject({ zone: 'America/New_York', name: 'EST' });
    const kolkata = chart('Asia/Kolkata').frame();
    expect(kolkata.timeZone.timestamp(moment)).toBe('2026-11-23 11:00');
    expect(kolkata.timeZone.name).toBe('GMT+5:30');
  });

  it('follows a new zone at once, the candles where they were', () => {
    const engine = chart('UTC');
    const before = engine.frame();
    engine.setTimeZone('America/New_York');
    const after = engine.frame();
    expect(after.bars).toBe(before.bars);
    expect(after.timeTicks).not.toEqual(before.timeTicks);
    expect(after.timeTicks.every((tick) => /^(\d\d-\d\d|\d\d:\d\d)$/.test(tick.label))).toBe(true);
    expect(after.timeZone.name).toBe('EST');
  });

  it('reads a daily candle as its UTC day in any zone', () => {
    const york = chart('America/New_York', '1D').frame();
    const utc = chart('UTC', '1D').frame();
    expect(york.timeTicks).toEqual(utc.timeTicks);
    expect(york.timeZone.timestamp(NOV_23)).toBe('2026-11-23 00:00');
    // The corner still names the zone picked.
    expect(york.timeZone.name).toBe('EST');
  });

  it('names the zone at the time axis’ right end, and keeps the labels clear of it', () => {
    const frame = chart('America/New_York').frame();
    const place = frame.timeZone.place;
    expect(place).not.toBeNull();
    if (place === null) return;
    expect(place.x + place.width).toBe(frame.timeAxis.x + frame.timeAxis.width);
    expect(place.y).toBe(frame.timeAxis.y);
    expect(place.width).toBe(fixedMeasure('EST', frame.theme.timeFont) + 12);
  });
});

describe('the time axis’ corner', () => {
  it('keeps every time label clear of the zone’s name, wherever the chart is scrolled', () => {
    let crowded = 0;
    for (let offset = 0; offset < 24; offset += 1) {
      const engine = testEngine({ wallClock: () => Date.parse('2026-11-24T12:00:00Z') });
      engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
      engine.setBars(bars(NOV_23, 200, HOUR));
      engine.setTimeZone('America/New_York');
      engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
      engine.moveViewport(
        { horizontal: { visible: 60, rightOffset: offset }, vertical: { zoom: 1, manual: null } },
        'api',
      );
      const frame = engine.frame();
      const place = frame.timeZone.place;
      if (place === null) throw new Error('no room for the zone');
      const half = (text: string) => fixedMeasure(text, frame.theme.timeFont) / 2;
      // A tick whose label would reach under the name: the axis must leave it out.
      crowded += frame.timeTicks.filter(
        (tick) => frame.projection.x(tick.value) + half(tick.label) > place.x,
      ).length;
      const labels = gather(paintAll(engine).scene.displayList()).texts.filter(
        (text) => text.y > frame.timeAxis.y && text.text !== frame.timeZone.name,
      );
      for (const label of labels) {
        expect(label.x + half(label.text), `${label.text} at offset ${offset}`).toBeLessThanOrEqual(
          place.x,
        );
      }
    }
    expect(crowded).toBeGreaterThan(0);
  });
});

describe('the second charts review', () => {
  it('R16: no room for the zone’s name in the time axis, no name there', () => {
    const at = (cssWidth: number) => {
      const engine = testEngine({
        size: { cssWidth, cssHeight: 300, dpr: 1 },
        wallClock: () => Date.parse('2026-11-24T12:00:00Z'),
      });
      engine.setMarket({ market: { source: 'binance', symbol: 'BTCUSDT' }, timeframe: '1h' });
      engine.setBars(bars(NOV_23, 50, HOUR));
      engine.setTimeZone('America/New_York');
      return engine.frame();
    };
    const wide = at(760);
    const width = fixedMeasure('EST', wide.theme.timeFont) + 12;
    expect(wide.timeZone.place?.width).toBe(width);
    // A time axis under twice the name's width leaves it out, and keeps the name for the menu.
    let narrow = at(760);
    for (let css = 760; css > 0 && narrow.timeZone.place !== null; css -= 4) narrow = at(css);
    expect(narrow.timeAxis.width).toBeLessThan(2 * width);
    expect(narrow.timeAxis.width).toBeGreaterThan(width);
    expect(narrow.timeZone.place).toBeNull();
    expect(narrow.timeZone.name).toBe('EST');
  });
});
