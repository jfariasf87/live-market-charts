// Tests for script panes, scale contributions, the `force_overlay` split and visual order on
// `testEngine` with `attachPineSeries` and `attachSeries`.
import { DISPLAY, type LineExtend } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import type { DisplayOp, DisplayValue } from '../../api/index.ts';
import { gather, paintAll, series, testEngine } from '../../engine/testing.ts';
import { attachSeries } from '../../series/index.ts';
import { packedCss } from '../../theme/index.ts';
import { attachPineSeries, frameBarColors } from '../series/index.ts';
import {
  decodeBoolChannel,
  decodeNumberChannel,
  toPineOutputView,
} from '../store-adapter/testing.ts';

describe('Pine panes, force_overlay and visual order on testEngine', () => {
  it('paints a pane script in its own pane and scales its axis to its values', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setBars(series(20));
    engine.setPine(
      'rsi',
      toPineOutputView({
        overlay: false,
        barCount: 20,
        plots: [
          {
            id: 0,
            title: 'RSI',
            color: 0x00ff00ff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: false,
            values: decodeNumberChannel(Array.from({ length: 20 }, (_, i) => 30 + i * 2)),
            colors: decodeNumberChannel(Array.from({ length: 20 }, () => 0x00ff00ff)),
          },
        ],
        hlines: [
          { id: 0, value: 70, color: 0x808080ff, title: 'Upper', style: 'dashed' },
          { id: 1, value: 30, color: 0x808080ff, title: 'Lower', style: 'dashed' },
        ],
      }),
      {
        name: 'RSI',
        visible: true,
        visualOrder: 'script',
        paneCollapsed: false,
        order: 0,
      },
    );

    const frame = engine.frame();
    expect(frame.panes).toHaveLength(1);
    const pane = frame.panes[0];
    expect(pane?.scale?.minimum).toBeCloseTo(26, 5);
    expect(pane?.scale?.maximum).toBeCloseTo(74, 5);

    const drawn = gather(paintAll(engine).scene.displayList());
    const paneTop = pane?.rect.y ?? 0;
    const paneSegments = drawn.segments.filter(
      (seg) => seg.color === '#00ff00' && seg.from[1] > paneTop && seg.to[1] > paneTop,
    );
    expect(paneSegments).toHaveLength(19);
  });

  it('splits force_overlay visuals onto the main chart while keeping the pane script in its pane', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setBars(series(10));
    engine.setPine(
      'combo',
      toPineOutputView({
        overlay: false,
        barCount: 10,
        plots: [
          {
            id: 0,
            title: 'Oscillator',
            color: 0x00ff00ff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: false,
            values: decodeNumberChannel(Array.from({ length: 10 }, () => 50)),
            colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0x00ff00ff)),
          },
          {
            id: 1,
            title: 'Forced Overlay Band',
            color: 0xff00ffff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: true,
            values: decodeNumberChannel(Array.from({ length: 10 }, () => 500)),
            colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0xff00ffff)),
          },
        ],
      }),
      {
        name: 'Combo',
        visible: true,
        visualOrder: 'script',
        paneCollapsed: false,
        order: 0,
      },
    );

    const frame = engine.frame();
    // The forced overlay plot at 500 stretches the main chart's scale, not the pane's scale (which stays around 50).
    expect(frame.scale?.maximum).toBeGreaterThanOrEqual(500);
    expect(frame.panes[0]?.scale?.maximum).toBeCloseTo(50.5, 2);

    const drawn = gather(paintAll(engine).scene.displayList());
    const plotBottom = frame.plot.y + frame.plot.height;
    const paneTop = frame.panes[0]?.rect.y ?? 0;

    // Forced plot paints in the main plot area.
    const mainForced = drawn.segments.filter(
      (seg) => seg.color === '#ff00ff' && seg.from[1] <= plotBottom,
    );
    expect(mainForced).toHaveLength(9);

    // Unforced plot paints in the script pane.
    const paneOsc = drawn.segments.filter(
      (seg) => seg.color === '#00ff00' && seg.from[1] >= paneTop,
    );
    expect(paneOsc).toHaveLength(9);
  });

  it('orders behind-chart visuals before the main series and front visuals after it', () => {
    const engine = testEngine();
    attachSeries(engine);
    attachPineSeries(engine);
    engine.setStyle({ bullish: 0x11aa11ff, bearish: 0xaa1111ff });
    engine.setBars(series(10));

    engine.setPine(
      'behind-script',
      toPineOutputView({
        overlay: true,
        barCount: 10,
        behindChart: true,
        plots: [
          {
            id: 0,
            title: 'Behind',
            color: 0x123456ff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: false,
            values: decodeNumberChannel(Array.from({ length: 10 }, () => 100)),
            colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0x123456ff)),
          },
        ],
      }),
      {
        name: 'Behind',
        visible: true,
        visualOrder: 'script',
        paneCollapsed: false,
        order: 0,
      },
    );

    engine.setPine(
      'front-script',
      toPineOutputView({
        overlay: true,
        barCount: 10,
        behindChart: true,
        plots: [
          {
            id: 0,
            title: 'Forced Front',
            color: 0x654321ff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: false,
            values: decodeNumberChannel(Array.from({ length: 10 }, () => 105)),
            colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0x654321ff)),
          },
        ],
      }),
      {
        name: 'Front',
        visible: true,
        visualOrder: 'front',
        paneCollapsed: false,
        order: 1,
      },
    );

    const list = paintAll(engine).scene.displayList();
    const behindAt = list.findIndex((op) => op.op === 'set' && op.value === '#123456');
    const candleAt = list.findIndex(
      (op) => op.op === 'set' && (op.value === '#11aa11' || op.value === '#aa1111'),
    );
    const frontAt = list.findIndex((op) => op.op === 'set' && op.value === '#654321');

    expect(behindAt).toBeGreaterThanOrEqual(0);
    expect(candleAt).toBeGreaterThan(behindAt);
    expect(frontAt).toBeGreaterThan(candleAt);
  });

  it('detaching attachPineSeries removes all Pine layers and scale contributors', () => {
    const engine = testEngine();
    const detach = attachPineSeries(engine);
    engine.setBars(series(10));
    engine.setPine(
      'overlay',
      toPineOutputView({
        overlay: true,
        barCount: 10,
        plots: [
          {
            id: 0,
            title: 'High Plot',
            color: 0xff0000ff,
            lineWidth: 2,
            style: 'line',
            display: DISPLAY.pane,
            histBase: 0,
            forceOverlay: false,
            values: decodeNumberChannel(Array.from({ length: 10 }, () => 900)),
            colors: decodeNumberChannel(Array.from({ length: 10 }, () => 0xff0000ff)),
          },
        ],
      }),
      {
        name: 'Overlay',
        visible: true,
        visualOrder: 'script',
        paneCollapsed: false,
        order: 0,
      },
    );

    expect(engine.frame().scale?.maximum).toBeGreaterThanOrEqual(900);
    expect(
      gather(paintAll(engine).scene.displayList()).segments.some((s) => s.color === '#ff0000'),
    ).toBe(true);

    detach();
    expect(engine.frame().scale?.maximum).toBeLessThan(300);
    expect(
      gather(paintAll(engine).scene.displayList()).segments.some((s) => s.color === '#ff0000'),
    ).toBe(false);
  });
});

/** Each circle `list` fills: its centre's height and the colour it is filled in. */
function filledCircles(list: readonly DisplayOp[]): { y: number; fill: DisplayValue }[] {
  const circles: { y: number; fill: DisplayValue }[] = [];
  let fill: DisplayValue = '#000000';
  let y: number | null = null;
  for (const op of list) {
    if (op.op === 'set') {
      if (op.prop === 'fillStyle') fill = op.value;
    } else if (op.op === 'beginPath') {
      y = null;
    } else if (op.op === 'arc') {
      y = Number(op.args[1]);
    } else if (op.op === 'fill' && y !== null) {
      circles.push({ y, fill });
    }
  }
  return circles;
}

const PLACEMENT = { visible: true, visualOrder: 'script', paneCollapsed: false } as const;
const each = (count: number, value: number | null) => Array.from({ length: count }, () => value);

function linePlot(id: number, color: number, values: readonly (number | null)[]) {
  return {
    id,
    title: null,
    color,
    lineWidth: 1,
    style: 'line' as const,
    display: DISPLAY.all,
    histBase: 0,
    forceOverlay: false,
    values: decodeNumberChannel(values),
    colors: decodeNumberChannel(values.map(() => color)),
  };
}

function barColors(colors: readonly (number | null)[]) {
  return [{ id: 0, title: null, colors: decodeNumberChannel(colors) }];
}

describe('Script panes, the scripts order and the scales on testEngine', () => {
  it('a pane script paints its bgcolor in its pane, and what it forces onto the chart only there', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setBars(series(10));
    const background = 0x0000ff30;
    const candleColor = 0xff00ffff;
    const markerColor = 0xffff00ff;
    engine.setPine(
      'osc',
      toPineOutputView({
        overlay: false,
        barCount: 10,
        backgrounds: barColors(each(10, background)),
        plots: [linePlot(0, 0x00ff00ff, each(10, 50))],
        candles: [
          {
            id: 1,
            title: null,
            display: DISPLAY.all,
            barStyle: false,
            editable: true,
            forceOverlay: true,
            opens: decodeNumberChannel(each(10, 100)),
            highs: decodeNumberChannel(each(10, 105)),
            lows: decodeNumberChannel(each(10, 95)),
            closes: decodeNumberChannel(each(10, 102)),
            colors: decodeNumberChannel(each(10, candleColor)),
            wickColors: decodeNumberChannel(each(10, candleColor)),
            borderColors: decodeNumberChannel(each(10, null)),
          },
        ],
        markers: [
          {
            id: 2,
            markerKind: 'shape',
            title: null,
            character: null,
            color: markerColor,
            location: 'below_bar',
            style: 'circle',
            size: 'small',
            display: DISPLAY.all,
            forceOverlay: true,
            values: decodeBoolChannel(Array.from({ length: 10 }, () => true)),
            prices: decodeNumberChannel(each(10, null)),
            colors: decodeNumberChannel(each(10, markerColor)),
            texts: Array.from({ length: 10 }, () => null),
            textColors: decodeNumberChannel(each(10, null)),
          },
        ],
      }),
      { ...PLACEMENT, name: 'Osc', order: 0 },
    );
    const frame = engine.frame();
    const scale = frame.panes[0]?.scale;
    if (scale === undefined || scale === null) throw new Error('expected an expanded pane');
    const plotBottom = frame.plot.y + frame.plot.height;
    const list = paintAll(engine).scene.displayList();
    const rects = gather(list).rects;

    const bands = rects.filter((rect) => rect.fill === packedCss(background));
    expect(bands).toHaveLength(10);
    for (const band of bands) expect([band.y, band.height]).toEqual([scale.top, scale.height]);

    // The forced candle (a wick and a body a bar) and marker are on the chart, not in the pane.
    const candles = rects.filter((rect) => rect.fill === packedCss(candleColor));
    expect(candles).toHaveLength(20);
    for (const rect of candles) expect(rect.y + rect.height).toBeLessThanOrEqual(plotBottom);
    const markers = filledCircles(list).filter((circle) => circle.fill === packedCss(markerColor));
    expect(markers).toHaveLength(10);
    for (const marker of markers) expect(marker.y).toBeLessThanOrEqual(plotBottom);
  });

  it('the first visible script that colours a bar wins it; a hidden script draws and colours nothing', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setBars(series(10));
    engine.setPine(
      'hidden',
      toPineOutputView({
        overlay: true,
        barCount: 10,
        barColors: barColors(each(10, 0x0000ffff)),
        plots: [linePlot(0, 0x123456ff, each(10, 100))],
      }),
      { ...PLACEMENT, visible: false, name: 'Hidden', order: 0 },
    );
    // A pane script recolours the main chart's bars too.
    engine.setPine(
      'first',
      toPineOutputView({
        overlay: false,
        barCount: 10,
        barColors: barColors([...each(9, null), 0xff0000ff]),
      }),
      { ...PLACEMENT, name: 'First', order: 1 },
    );
    engine.setPine(
      'second',
      toPineOutputView({
        overlay: true,
        barCount: 10,
        barColors: barColors([...each(8, null), 0x00ff00ff, 0x00ff00ff]),
      }),
      { ...PLACEMENT, name: 'Second', order: 2 },
    );
    const recolour = frameBarColors(engine.frame());
    expect(recolour?.(9)).toBe('#ff0000');
    expect(recolour?.(8)).toBe('#00ff00');
    expect(recolour?.(0)).toBeNull();
    const drawn = gather(paintAll(engine).scene.displayList());
    expect(drawn.segments.some((segment) => segment.color === '#123456')).toBe(false);
  });

  it('what a pane script forces onto the chart sits behind the main series when it is sent behind', () => {
    const forcedAt = (visualOrder: 'behind' | 'script') => {
      const engine = testEngine();
      attachSeries(engine);
      attachPineSeries(engine);
      engine.setStyle({ bullish: 0x11aa11ff, bearish: 0xaa1111ff });
      engine.setBars(series(10));
      engine.setPine(
        'osc',
        toPineOutputView({
          overlay: false,
          barCount: 10,
          plots: [{ ...linePlot(0, 0x123456ff, each(10, 100)), forceOverlay: true }],
        }),
        { ...PLACEMENT, visualOrder, name: 'Osc', order: 0 },
      );
      const list = paintAll(engine).scene.displayList();
      const forced = list.findIndex((op) => op.op === 'set' && op.value === '#123456');
      const candle = list.findIndex(
        (op) => op.op === 'set' && (op.value === '#11aa11' || op.value === '#aa1111'),
      );
      expect(forced).toBeGreaterThanOrEqual(0);
      expect(candle).toBeGreaterThanOrEqual(0);
      return forced < candle ? 'under' : 'over';
    };
    expect(forcedAt('behind')).toBe('under');
    expect(forcedAt('script')).toBe('over');
  });

  it('a drawing an overlay script puts past the last bar keeps as many free slots on the right', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
    engine.setBars(series(30));
    expect(engine.frame().window.reserved).toBe(0);
    engine.setPine(
      'stack',
      toPineOutputView({
        overlay: true,
        barCount: 30,
        lines: [
          {
            id: 0,
            x1: 25,
            y1: 100,
            x2: 35,
            y2: 110,
            color: 0xff0000ff,
            width: 1,
            style: 'solid',
            extend: 'none',
            timeAnchored: false,
            forceOverlay: false,
          },
        ],
      }),
      { ...PLACEMENT, name: 'Stack', order: 0 },
    );
    // The line ends on bar 35, six past the newest (29).
    expect(engine.frame().window.reserved).toBe(6);
  });

  it('the scales fit what the scripts draw over the bars in view, not past them', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
    engine.setBars(series(40));
    engine.moveViewport(
      { horizontal: { visible: 20, rightOffset: 20 }, vertical: { zoom: 1, manual: null } },
      'api',
    );
    // The newest twenty bars are off screen to the right; there both scripts leap.
    engine.setPine(
      'overlay',
      toPineOutputView({
        overlay: true,
        barCount: 40,
        plots: [linePlot(0, 0xff0000ff, [...each(20, 100), ...each(20, 900)])],
      }),
      { ...PLACEMENT, name: 'Overlay', order: 0 },
    );
    engine.setPine(
      'osc',
      toPineOutputView({
        overlay: false,
        barCount: 40,
        plots: [linePlot(0, 0x00ff00ff, [...each(20, 50), ...each(20, 500)])],
      }),
      { ...PLACEMENT, name: 'Osc', order: 1 },
    );
    const frame = engine.frame();
    expect([frame.window.start, frame.window.end]).toEqual([0, 20]);
    expect(frame.scale?.maximum).toBeLessThan(200);
    expect(frame.panes[0]?.scale?.maximum).toBeCloseTo(50.5, 5);
  });
});

describe('extended drawings on the scales (the chart accuracy review R4)', () => {
  type Output = Parameters<typeof toPineOutputView>[0];

  /** The pane scale of a script drawing `drawings`, on 200 bars showing the newest 120. */
  function paneScale(drawings: Output): { readonly minimum: number; readonly maximum: number } {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
    engine.setBars(series(200));
    engine.moveViewport(
      { horizontal: { visible: 120, rightOffset: 0 }, vertical: { zoom: 1, manual: null } },
      'api',
    );
    engine.setPine('levels', toPineOutputView({ overlay: false, barCount: 200, ...drawings }), {
      ...PLACEMENT,
      name: 'Levels',
      order: 0,
    });
    const frame = engine.frame();
    expect([frame.window.start, frame.window.end]).toEqual([80, 200]);
    const scale = frame.panes[0]?.scale;
    if (scale === null || scale === undefined) throw new Error('no pane scale');
    return scale;
  }

  function line(x1: number, y1: number, x2: number, y2: number, extend: LineExtend) {
    return {
      id: 1,
      x1,
      y1,
      x2,
      y2,
      color: 0xffffffff,
      width: 1,
      style: 'solid' as const,
      extend,
      timeAnchored: false,
      forceOverlay: false,
    };
  }

  /** Whether `scale` shows `low..high` and nothing far past it. */
  function fits(
    scale: { readonly minimum: number; readonly maximum: number },
    low: number,
    high: number,
  ) {
    const room = Math.max((high - low) * 0.25, 1e-6);
    return (
      scale.minimum <= low &&
      scale.minimum >= low - room &&
      scale.maximum >= high &&
      scale.maximum <= high + room
    );
  }

  it('R4: a line extended past the view counts for the scale with the prices it reaches', () => {
    const flat = paneScale({ lines: [line(0, 1_000, 10, 1_000, 'right')] });
    expect(flat.minimum).toBeLessThan(1_000);
    expect(flat.maximum).toBeGreaterThan(1_000);
    // A sloped one, a point a bar: 1,080 at bar 80 and 1,199 at bar 199.
    expect(fits(paneScale({ lines: [line(0, 1_000, 10, 1_010, 'right')] }), 1_080, 1_199)).toBe(
      true,
    );
    // From past the newest bar, extended left: 720 at bar 80, 601 at bar 199.
    expect(fits(paneScale({ lines: [line(300, 500, 310, 490, 'left')] }), 601, 720)).toBe(true);
    expect(fits(paneScale({ lines: [line(300, 500, 310, 490, 'both')] }), 601, 720)).toBe(true);
    // Extended away from the view, or not at all, it does not reach it.
    expect(paneScale({ lines: [line(0, 1_000, 10, 1_010, 'left')] }).maximum).toBe(1);
    expect(paneScale({ lines: [line(0, 1_000, 10, 1_010, 'none')] }).maximum).toBe(1);
  });

  it('R4: an overlay line extended into the view holds the price chart scale', () => {
    const engine = testEngine();
    attachPineSeries(engine);
    engine.setCanvas({ margins: { top: 0, bottom: 0, right: 0 } });
    engine.setBars(series(200));
    engine.moveViewport(
      { horizontal: { visible: 120, rightOffset: 0 }, vertical: { zoom: 1, manual: null } },
      'api',
    );
    engine.setPine(
      'level',
      toPineOutputView({
        overlay: true,
        barCount: 200,
        lines: [line(0, 1_000, 10, 1_000, 'right')],
      }),
      { ...PLACEMENT, name: 'Level', order: 0 },
    );
    expect(engine.frame().scale?.maximum).toBeGreaterThanOrEqual(1_000);
  });

  it('R4: a box extended into the view counts for the scale', () => {
    const box = (extend: LineExtend) => ({
      id: 1,
      left: 0,
      top: 900,
      right: 10,
      bottom: 800,
      borderColor: 0xffffffff,
      backgroundColor: null,
      borderWidth: 1,
      borderStyle: 'solid' as const,
      extend,
      text: '',
      textColor: 0,
      textSize: 'auto' as const,
      textHorizontalAlign: 'center' as const,
      textVerticalAlign: 'center' as const,
      timeAnchored: false,
      forceOverlay: false,
    });
    expect(fits(paneScale({ boxes: [box('right')] }), 800, 900)).toBe(true);
    expect(fits(paneScale({ boxes: [box('both')] }), 800, 900)).toBe(true);
    expect(paneScale({ boxes: [box('left')] }).maximum).toBe(1);
    expect(paneScale({ boxes: [box('none')] }).maximum).toBe(1);
  });
});
