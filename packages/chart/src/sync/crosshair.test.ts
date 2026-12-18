// The crosshair on linked charts (chart-sync.md, The crosshair): shared by time, not by place on
// the plot. The chart under the pointer reports the instant at its slot position, and every other
// chart draws its column where that instant falls on its own bars, so charts of another zoom,
// timeframe or history point at the same instant. A price-based chart neither reports one nor
// draws another's.
import { TimeAxis } from '@md/core/chart/sync';
import { BAR_STRIDE } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { barList } from '../api/index.ts';
import { attachCrosshair } from '../crosshair/index.ts';
import { gather, paintAll } from '../engine/testing.ts';
import { Rig } from '../interaction/testing.ts';
import { ChartLinks, columnTime, instantAt } from './links.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = 1_700_000_000_000;

function series(start: number, step: number, count: number): Float64Array {
  const block = new Float64Array(count * BAR_STRIDE);
  for (let index = 0; index < count; index += 1) {
    const close = 100 + Math.sin(index * 0.3) * 20 + index * 0.1;
    block.set(
      [
        start + index * step,
        start + (index + 1) * step - 1,
        close - 1,
        close + 2,
        close - 3,
        close,
        1,
      ],
      index * BAR_STRIDE,
    );
  }
  return block;
}

/** Charts linked by the crosshair, each with its crosshair layer, over `bars`. */
function linked(...bars: Float64Array[]): { rigs: Rig[]; links: ChartLinks } {
  const links = new ChartLinks({ requestFrame: () => {} });
  const rigs = bars.map((block, index) => {
    const rig = new Rig({ bars: block });
    attachCrosshair(rig.engine, rig.interaction, { now: () => rig.now });
    links.add(String(index), rig.engine);
    return rig;
  });
  return { rigs, links };
}

/** The instant at plot position `x` of `rig`'s chart (`TimeAxis::time_at` at its slot). */
function instantAtX(rig: Rig, x: number): number {
  const { plot, window, bars } = rig.frame();
  const slot = (x - plot.x) / window.slotWidth - window.lead + window.start;
  return new TimeAxis(barList(bars)).timeAt(slot) ?? Number.NaN;
}

/** Where `rig`'s chart draws another chart's column; `null` without one. */
function columnX(rig: Rig): number | null {
  const time = rig.engine.linkedCrosshairTime;
  if (time === null) return null;
  const { projection } = rig.frame();
  return projection.x(projection.indexOfTime(time));
}

/** The vertical crosshair lines `rig`'s overlay canvas painted. */
function verticals(rig: Rig): number[] {
  const { crosshair } = rig.frame().theme;
  return gather(paintAll(rig.engine).overlay.displayList())
    .segments.filter((line) => line.color === crosshair.color && line.from[0] === line.to[0])
    .map((line) => line.from[0]);
}

describe('the crosshair on linked charts', () => {
  it('points at the same instant on charts of another timeframe and zoom', () => {
    const { rigs } = linked(series(T0, HOUR, 400), series(T0, 15 * MINUTE, 1600));
    const [hourly, quarters] = rigs as [Rig, Rig];
    quarters.engine.setViewport({ visibleBars: 300, rightOffset: 37 });
    for (const fraction of [0.3, 0.55, 0.8]) {
      const { plot } = hourly.frame();
      const x = plot.x + plot.width * fraction;
      hourly.send('move', { x, y: 200 });
      const at = columnX(quarters);
      expect(at, `${fraction}: a column`).not.toBeNull();
      // The same instant, up to the whole milliseconds a time is kept in.
      expect(Math.abs(instantAtX(quarters, at ?? 0) - instantAtX(hourly, x))).toBeLessThan(10);
      expect(verticals(quarters).length, 'it is painted').toBe(1);
    }
  });

  it('the instant round-trips through any chart’s own bars', () => {
    const hourly = new Rig({ bars: series(T0, HOUR, 400) }).engine.linkState();
    const quarters = new Rig({ bars: series(T0, 15 * MINUTE, 1600) }).engine.linkState();
    if (hourly === null || quarters === null) throw new Error('both take part');
    // The pointer at the centre of hourly bar 250 points half an hour into it.
    const time = T0 + 250 * HOUR;
    expect(instantAt(hourly, time)).toBe(T0 + 250 * HOUR + 30 * MINUTE);
    // On the quarters chart that instant is the edge where bar 1002 begins: the column's time
    // there is half-way through bar 1001, as that chart's bars are centred on their index.
    const column = columnTime(quarters, T0 + 250 * HOUR + 30 * MINUTE) ?? 0;
    expect(column).toBe(T0 + 1001 * 15 * MINUTE + 7.5 * MINUTE);
  });

  it('the pointer leaving takes the column away; moving to another chart moves it there', () => {
    const { rigs } = linked(series(T0, HOUR, 400), series(T0, HOUR, 400));
    const [a, b] = rigs as [Rig, Rig];
    a.send('move', { x: 300, y: 200 });
    expect(b.engine.linkedCrosshairTime).not.toBeNull();
    expect(a.engine.linkedCrosshairTime, 'the chart under the pointer draws its own').toBeNull();
    a.send('leave', { x: 300, y: 200 }, { button: null });
    expect(b.engine.linkedCrosshairTime).toBeNull();
    b.send('move', { x: 200, y: 200 });
    expect(a.engine.linkedCrosshairTime).not.toBeNull();
    expect(b.engine.linkedCrosshairTime).toBeNull();
    // A leave reported late, after the pointer is already on the next chart, does not take the
    // column the next chart put up.
    a.send('move', { x: 300, y: 200 });
    b.send('move', { x: 210, y: 200 });
    a.send('leave', { x: 300, y: 200 }, { button: null });
    expect(a.engine.linkedCrosshairTime).not.toBeNull();
    expect(b.engine.linkedCrosshairTime).toBeNull();
  });

  it('a price-based chart neither shares its crosshair nor shows another’s', () => {
    const { rigs } = linked(series(T0, HOUR, 400), series(T0, HOUR, 400));
    const [time, bricks] = rigs as [Rig, Rig];
    bricks.engine.setChartType('renko');
    time.send('move', { x: 300, y: 200 });
    expect(bricks.engine.linkedCrosshairTime).toBeNull();
    time.send('leave', { x: 300, y: 200 }, { button: null });
    bricks.send('move', { x: 300, y: 200 });
    expect(time.engine.linkedCrosshairTime).toBeNull();
  });

  it('with the crosshair unlinked nothing is shared, and the columns shown go', () => {
    const { rigs, links } = linked(series(T0, HOUR, 400), series(T0, HOUR, 400));
    const [a, b] = rigs as [Rig, Rig];
    a.send('move', { x: 300, y: 200 });
    expect(b.engine.linkedCrosshairTime).not.toBeNull();
    links.setCrosshair(false);
    expect(b.engine.linkedCrosshairTime).toBeNull();
    a.send('move', { x: 320, y: 200 });
    expect(b.engine.linkedCrosshairTime).toBeNull();
    links.setCrosshair(true);
    a.send('move', { x: 340, y: 200 });
    expect(b.engine.linkedCrosshairTime).not.toBeNull();
  });

  it('a chart that leaves the links loses the column and stops sharing its own', () => {
    const { rigs, links } = linked(series(T0, HOUR, 400), series(T0, HOUR, 400));
    const [a, b] = rigs as [Rig, Rig];
    a.send('move', { x: 300, y: 200 });
    links.remove('1');
    expect(b.engine.linkedCrosshairTime).toBeNull();
    b.send('move', { x: 300, y: 200 });
    expect(a.engine.linkedCrosshairTime).toBeNull();
    links.remove('0');
    links.add('0', a.engine);
    a.send('move', { x: 310, y: 200 });
    expect(b.engine.linkedCrosshairTime).toBeNull();
  });
});
