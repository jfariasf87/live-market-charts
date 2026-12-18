// The Volume Profile against an independent reference: each candle's volume spread evenly over its
// range into rows, buying and selling by its direction, the point of control and the value area
// grown from it one row at a time; the rows' boxes and the lines exactly as the method places
// them, for every range kind, on the app's engine.
import type { DecodedOutputSnapshot } from '@md/pine-bridge/decode';
import { createPineTsEngine } from '@md/pine-bridge/pinets';
import type { Candle } from '@md/protocol/base';
import type { InputValues } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES } from '../index.ts';
import { expectNear } from './pinets.ts';
import { bars, candleAt, runScript } from './run.ts';

const SOURCE = BUNDLED_SOURCES['volume-profile'];
const DAY = 86_400_000;
const HOUR = 3_600_000;

type RangeKind = 'Visible range' | 'Fixed range' | 'Each day' | 'Each week' | 'Each month';

interface Params {
  readonly rangeKind: RangeKind;
  readonly start: number;
  readonly end: number;
  readonly periods: number;
  readonly rowCount: number;
  readonly valueAreaPercent: number;
  readonly widthPercent: number;
  readonly showSides: boolean;
  readonly showValueLines: boolean;
}

const DEFAULTS: Params = {
  rangeKind: 'Visible range',
  start: 0,
  end: 0,
  periods: 5,
  rowCount: 24,
  valueAreaPercent: 70,
  widthPercent: 30,
  showSides: true,
  showValueLines: true,
};

/** A box or a line as the reference places it; the colour is the side and whether it is inside. */
interface Shape {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly kind: 'buy' | 'sell' | 'poc' | 'value';
  readonly inside: boolean;
}

/** The rows of bars `from` to `to` (indices, from the older) and the shapes they draw. */
function profileOf(
  candles: readonly Candle[],
  from: number,
  to: number,
  fromRight: boolean,
  params: Params,
): Shape[] {
  const range = candles.slice(from, to + 1);
  const top = Math.max(...range.map((c) => c.high));
  const bottom = Math.min(...range.map((c) => c.low));
  const flat = top - bottom <= 0;
  const rows = flat ? 1 : params.rowCount;
  const height = flat ? Math.max(Math.abs(top) * 0.0005, 0.01) : (top - bottom) / rows;
  const lowest = flat ? bottom - height / 2 : bottom;
  const buying = new Array<number>(rows).fill(0);
  const selling = new Array<number>(rows).fill(0);
  for (const c of range) {
    if (!(c.volume > 0)) continue;
    const clampRow = (price: number) =>
      Math.max(0, Math.min(rows - 1, Math.floor((price - lowest) / height)));
    for (let r = clampRow(c.low); r <= clampRow(c.high); r += 1) {
      const share =
        c.high > c.low
          ? (Math.min(c.high, lowest + (r + 1) * height) - Math.max(c.low, lowest + r * height)) /
            (c.high - c.low)
          : 1;
      if (share <= 0) continue;
      const side = c.close >= c.open ? buying : selling;
      side[r] = (side[r] ?? 0) + c.volume * share;
    }
  }
  const totals = buying.map((b, r) => b + (selling[r] ?? 0));
  const total = totals.reduce((sum, t) => sum + t, 0);
  if (total <= 0) return [];
  let poc = 0;
  totals.forEach((t, r) => {
    if (t > (totals[poc] ?? 0)) poc = r;
  });
  const target = (total * params.valueAreaPercent) / 100;
  let held = totals[poc] ?? 0;
  let below = poc;
  let above = poc;
  while (held < target && (below > 0 || above < rows - 1)) {
    const up = above < rows - 1 ? (totals[above + 1] ?? 0) : -1;
    const down = below > 0 ? (totals[below - 1] ?? 0) : -1;
    if (up >= down) {
      above += 1;
      held += up;
    } else {
      below -= 1;
      held += down;
    }
  }
  const widest = Math.max(1, Math.round(((to - from) * params.widthPercent) / 100));
  const busiest = totals[poc] ?? 1;
  const shapes: Shape[] = [];
  totals.forEach((t, r) => {
    const length = Math.round((widest * t) / busiest);
    if (length <= 0) return;
    const inside = r >= below && r <= above;
    const rowBottom = lowest + r * height;
    const rowTop = rowBottom + height;
    const x0 = fromRight ? to - length : from;
    const box = (left: number, right: number, kind: 'buy' | 'sell'): Shape => ({
      left,
      right,
      top: rowTop,
      bottom: rowBottom,
      kind,
      inside,
    });
    if (!params.showSides) {
      shapes.push(box(x0, x0 + length, 'buy'));
      return;
    }
    const split = Math.round((length * (buying[r] ?? 0)) / t);
    if (split > 0) shapes.push(box(x0, x0 + split, 'buy'));
    if (split < length) shapes.push(box(x0 + split, x0 + length, 'sell'));
  });
  const line = (price: number, kind: 'poc' | 'value'): Shape => ({
    left: from,
    right: to,
    top: price,
    bottom: price,
    kind,
    inside: true,
  });
  shapes.push(line(lowest + (poc + 0.5) * height, 'poc'));
  if (params.showValueLines) {
    shapes.push(line(lowest + (above + 1) * height, 'value'));
    shapes.push(line(lowest + below * height, 'value'));
  }
  return shapes;
}

function periodOf(kind: RangeKind, t: number): number {
  const day = Math.floor(t / DAY);
  if (kind === 'Each day') return day;
  if (kind === 'Each week') return Math.floor((day + 3) / 7);
  const date = new Date(t);
  return date.getUTCFullYear() * 12 + date.getUTCMonth() + 1;
}

function reference(
  candles: readonly Candle[],
  params: Params,
  visible: readonly [number, number] | null,
): Shape[] {
  const last = candles.length - 1;
  const first = candles[0];
  const newest = candles[last];
  if (first === undefined || newest === undefined) return [];
  if (params.rangeKind === 'Visible range' || params.rangeKind === 'Fixed range') {
    const isVisible = params.rangeKind === 'Visible range';
    const fromTime = isVisible ? (visible?.[0] ?? 0) : params.start;
    const toTime = isVisible ? (visible?.[1] ?? 0) : params.end;
    const fromT = fromTime <= 0 ? first.openTime : fromTime;
    const toT = toTime <= 0 || toTime < fromT ? newest.openTime : toTime;
    const inside = candles.flatMap((c, i) => (c.openTime >= fromT && c.openTime <= toT ? [i] : []));
    const from = inside[0];
    const to = inside.at(-1);
    return from === undefined || to === undefined
      ? []
      : profileOf(candles, from, to, isVisible, params);
  }
  const perProfile = params.showSides ? 2 * params.rowCount : params.rowCount;
  const shown = Math.min(params.periods, Math.max(1, Math.floor(500 / perProfile)));
  const shapes: Shape[] = [];
  let to = last;
  let count = 0;
  for (let i = last - 1; i >= -1 && count < shown; i -= 1) {
    const current = candles[to];
    const bar = candles[i];
    if (current === undefined) break;
    if (
      bar === undefined ||
      periodOf(params.rangeKind, bar.openTime) !== periodOf(params.rangeKind, current.openTime)
    ) {
      shapes.push(...profileOf(candles, i + 1, to, false, params));
      count += 1;
      to = i;
    }
  }
  return shapes;
}

const BUY = 0xa09b87;
const SELL = 0x734e1e;
const POC = 0xffca28;

/** A coordinate the script drew, which is never `na` here. */
function at(value: number | null, what: string): number {
  expect(value, what).not.toBeNull();
  return value ?? Number.NaN;
}

/** The script's boxes and lines as shapes, in the order it drew them. */
function drawn(output: DecodedOutputSnapshot): Shape[] {
  const shapes: Shape[] = [];
  for (const box of output.boxes) {
    const fill = at(box.backgroundColor, 'row colour');
    const rgb = fill >>> 8;
    const alpha = fill & 0xff;
    expect([BUY, SELL], 'row colour').toContain(rgb);
    expect([0xa6, 0x40], 'row alpha').toContain(alpha);
    expect(box.borderWidth).toBe(0);
    shapes.push({
      left: at(box.left, 'left'),
      right: at(box.right, 'right'),
      top: at(box.top, 'top'),
      bottom: at(box.bottom, 'bottom'),
      kind: rgb === BUY ? 'buy' : 'sell',
      inside: alpha === 0xa6,
    });
  }
  for (const line of output.lines) {
    expect(line.color >>> 8).toBe(POC);
    expect(line.y1).toBe(line.y2);
    shapes.push({
      left: at(line.x1, 'x1'),
      right: at(line.x2, 'x2'),
      top: at(line.y1, 'y1'),
      bottom: at(line.y2, 'y2'),
      kind: line.style === 'solid' ? 'poc' : 'value',
      inside: true,
    });
  }
  return shapes;
}

function sorted(shapes: readonly Shape[]): Shape[] {
  return [...shapes].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.bottom - b.bottom || a.left - b.left,
  );
}

function expectShapes(actual: readonly Shape[], expected: readonly Shape[], what: string): void {
  const a = sorted(actual);
  const e = sorted(expected);
  expect(a.length, `${what}: shapes`).toBe(e.length);
  a.forEach((shape, i) => {
    const want = e[i];
    if (want === undefined) return;
    expect([shape.kind, shape.inside, shape.left, shape.right], `${what} #${i}`).toEqual([
      want.kind,
      want.inside,
      want.left,
      want.right,
    ]);
    expectNear(shape.top, want.top, `${what} #${i} top`);
    expectNear(shape.bottom, want.bottom, `${what} #${i} bottom`);
  });
}

function inputsOf(params: Partial<Params>): InputValues {
  const values: Record<string, InputValues[string]> = {};
  for (const [id, value] of Object.entries(params)) {
    if (typeof value === 'string') values[id] = { kind: 'string', value };
    else if (typeof value === 'boolean') values[id] = { kind: 'bool', value };
    else if (id === 'start' || id === 'end') values[id] = { kind: 'int', value };
    else values[id] = { kind: 'int', value };
  }
  return values;
}

async function run(
  candles: readonly Candle[],
  over: Partial<Params>,
  visible: readonly [number, number] | null = null,
) {
  const engine = createPineTsEngine();
  const id = `vp-${Math.random().toString(36).slice(2)}`;
  const result = await runScript(engine, id, candles, SOURCE, inputsOf(over), visible);
  expect(result.error).toBeNull();
  return result.output;
}

async function check(
  name: string,
  candles: readonly Candle[],
  over: Partial<Params>,
  visible: readonly [number, number] | null = null,
): Promise<DecodedOutputSnapshot> {
  const output = await run(candles, over, visible);
  expectShapes(drawn(output), reference(candles, { ...DEFAULTS, ...over }, visible), name);
  return output;
}

const SERIES = syntheticBars(400, { spacingMs: HOUR });
const timeOf = (index: number) => SERIES[index]?.openTime ?? 0;

describe('volume profile', () => {
  it('a hand-worked range: rows, point of control and value area', async () => {
    // Four hourly candles between 100 and 104, four rows of 1.
    const candles = [
      candleAt(0, HOUR, 100, 102, 100, 102, 200), // buying, rows 0 and 1: 100 each
      candleAt(1, HOUR, 102, 102, 101, 101, 60), // selling, row 1: 60
      candleAt(2, HOUR, 101, 104, 101, 104, 30), // buying, rows 1 to 3: 10 each
      candleAt(3, HOUR, 103, 103, 103, 103, 50), // a doji at 103, row 3: 50 buying
    ];
    // Rows: 0 = 100, 1 = 170 (110 buying), 2 = 10, 3 = 60. Total 340, 70 % is 238. From the POC
    // (row 1, 170), row 0 (100) beats row 2 (10): 270, which holds it.
    const output = await check('hand-worked', candles, { rowCount: 4, widthPercent: 100 }, [
      candles[0]?.openTime ?? 0,
      candles[3]?.openTime ?? 0,
    ]);
    const poc = output.lines.find((line) => line.style === 'solid');
    expectNear(poc?.y1 ?? null, 101.5, 'POC at the middle of row 1');
    const levels = output.lines.filter((line) => line.style !== 'solid').map((l) => l.y1);
    expect(levels.sort()).toEqual([100, 102]);
    // The busiest row spans the range, bar 0 to bar 3, drawn from the right edge leftwards:
    // 110 of its 170 buying, 2 of its 3 bars.
    const pocRow = output.boxes.filter((box) => box.bottom === 101);
    expect(pocRow.map((box) => [box.left, box.right])).toEqual([
      [0, 2],
      [2, 3],
    ]);
  });

  it('ties: the value area takes the row above, the busiest row the lower', async () => {
    const view = (candles: readonly Candle[]): [number, number] => [
      candles[0]?.openTime ?? 0,
      candles.at(-1)?.openTime ?? 0,
    ];
    // Four rows of 1 from 100: 50, 100, 50, 0. 70 % is 140: rows 0 and 2 tie, and row 2 is taken.
    const even = [
      candleAt(0, HOUR, 100, 101, 100, 101, 50),
      candleAt(1, HOUR, 101, 102, 101, 102, 100),
      candleAt(2, HOUR, 102, 103, 102, 103, 50),
      candleAt(3, HOUR, 103, 104, 103, 104, 0),
    ];
    const evenOutput = await check('value area tie', even, { rowCount: 4 }, view(even));
    const levels = evenOutput.lines.filter((line) => line.style !== 'solid').map((l) => l.y1);
    expect(levels.sort()).toEqual([101, 103]);
    // 80, 80, 40, 0: the busiest rows tie, and the lower is the point of control.
    const twin = [
      candleAt(0, HOUR, 100, 101, 100, 101, 80),
      candleAt(1, HOUR, 101, 102, 101, 102, 80),
      candleAt(2, HOUR, 102, 103, 102, 103, 40),
      candleAt(3, HOUR, 103, 104, 103, 104, 0),
    ];
    const twinOutput = await check('busiest tie', twin, { rowCount: 4 }, view(twin));
    const poc = twinOutput.lines.find((line) => line.style === 'solid');
    expectNear(poc?.y1 ?? null, 100.5, 'POC in the lower of the tied rows');
  });

  it('the bars in view, with the defaults', async () => {
    await check('visible', SERIES, {}, [timeOf(120), timeOf(260)]);
  });

  it('a view past the newest bar runs to it; no view at all takes every bar', async () => {
    await check('past the end', SERIES, {}, [timeOf(300), timeOf(399) + 50 * HOUR]);
    await check('no view', SERIES.slice(0, 150), {});
  });

  it('a fixed range, unset ends, and an end before the start', async () => {
    await check('fixed', SERIES, { rangeKind: 'Fixed range', start: timeOf(50), end: timeOf(90) });
    await check('fixed from the start', SERIES, { rangeKind: 'Fixed range', end: timeOf(40) });
    await check('fixed to the end', SERIES, { rangeKind: 'Fixed range', start: timeOf(380) });
    await check('fixed backwards', SERIES, {
      rangeKind: 'Fixed range',
      start: timeOf(200),
      end: timeOf(100),
    });
    const after = await run(SERIES, {
      rangeKind: 'Fixed range',
      start: timeOf(399) + 10 * HOUR,
      end: timeOf(399) + 20 * HOUR,
    });
    expect(after.boxes).toEqual([]);
    expect(after.lines).toEqual([]);
  });

  it('each day, week and month: one profile a period, the newest first', async () => {
    const daily = await check('each day', SERIES, { rangeKind: 'Each day' });
    // Five days of hourly bars, each its own point of control.
    expect(daily.lines.filter((line) => line.style === 'solid')).toHaveLength(5);
    await check('each week', SERIES, { rangeKind: 'Each week', periods: 3 });
    const months = syntheticBars(1500, { spacingMs: HOUR });
    await check('each month', months, { rangeKind: 'Each month', periods: 2, rowCount: 10 });
  });

  it('never draws more than 500 boxes, dropping the oldest periods', async () => {
    const output = await check('capped', SERIES, {
      rangeKind: 'Each day',
      periods: 20,
      rowCount: 60,
    });
    expect(output.boxes.length).toBeLessThanOrEqual(500);
    expect(output.lines.filter((line) => line.style === 'solid')).toHaveLength(4);
  });

  it('every input runs on bars(300)', async () => {
    const candles = bars(300);
    const visible: [number, number] = [candles[100]?.openTime ?? 0, candles[299]?.openTime ?? 0];
    const cases: Partial<Params>[] = [
      {},
      {
        rangeKind: 'Fixed range',
        start: candles[10]?.openTime ?? 0,
        end: candles[60]?.openTime ?? 0,
      },
      { rangeKind: 'Each day' },
      { rangeKind: 'Each week' },
      { rangeKind: 'Each month' },
      { rowCount: 4, valueAreaPercent: 10, widthPercent: 5 },
      { rowCount: 60, valueAreaPercent: 100, widthPercent: 100 },
      { showSides: false, showValueLines: false },
      { rangeKind: 'Each day', periods: 1 },
    ];
    for (const over of cases) {
      const output = await check(JSON.stringify(over), candles, over, visible);
      expect(output.boxes.length, JSON.stringify(over)).toBeGreaterThan(0);
    }
  }, 60_000);

  it('a single bar, flat prices and no volume', async () => {
    const one = [candleAt(0, HOUR, 10, 12, 9, 11, 100)];
    await check('one bar', one, {});
    await check('one bar, each day', one, { rangeKind: 'Each day' });
    const flat = Array.from({ length: 30 }, (_, i) => candleAt(i, HOUR, 50, 50, 50, 50, 10));
    const flatOutput = await check('flat', flat, {});
    // Everything traded at one price: one row around it, all buying (close at the open).
    expect(flatOutput.boxes).toHaveLength(1);
    expect(flatOutput.boxes[0]?.top).toBeGreaterThan(50);
    expect(flatOutput.boxes[0]?.bottom).toBeLessThan(50);
    const silent = SERIES.slice(0, 50).map((c) => ({ ...c, volume: 0 }));
    const silentOutput = await check('no volume', silent, { rangeKind: 'Each day' });
    expect(silentOutput.boxes).toEqual([]);
    expect(silentOutput.lines).toEqual([]);
  });
});
