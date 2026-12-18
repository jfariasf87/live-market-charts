import { displayListText, normalizeDisplayList } from '@md/testkit/display';
import { describe, expect, it } from 'vitest';
import { CTX2D_METHODS, CTX2D_PROPERTIES, type Ctx2D, type Ctx2DMethod } from './ctx2d.ts';
import { FIXED_ADVANCE, fixedAdvanceMetrics, RecordingContext } from './recording.ts';

/** One call of every method, and what the display list says of it. */
const CALLS: Readonly<
  Record<Ctx2DMethod, { readonly args: readonly unknown[]; readonly recorded: readonly unknown[] }>
> = {
  save: { args: [], recorded: [] },
  restore: { args: [], recorded: [] },
  setLineDash: { args: [[4, 2.00049]], recorded: [[4, 2]] },
  translate: { args: [10, 20.1234], recorded: [10, 20.123] },
  scale: { args: [2, 2], recorded: [2, 2] },
  rotate: { args: [1.23456], recorded: [1.235] },
  transform: { args: [1, 0, 0, 1, 5, 6], recorded: [1, 0, 0, 1, 5, 6] },
  setTransform: { args: [2, 0, 0, 2, 0, 0], recorded: [2, 0, 0, 2, 0, 0] },
  resetTransform: { args: [], recorded: [] },
  beginPath: { args: [], recorded: [] },
  closePath: { args: [], recorded: [] },
  moveTo: { args: [0.5, -0.0001], recorded: [0.5, 0] },
  lineTo: { args: [100, 50], recorded: [100, 50] },
  quadraticCurveTo: { args: [1, 2, 3, 4], recorded: [1, 2, 3, 4] },
  bezierCurveTo: { args: [1, 2, 3, 4, 5, 6], recorded: [1, 2, 3, 4, 5, 6] },
  arc: { args: [5, 5, 3, 0, Math.PI * 2, true], recorded: [5, 5, 3, 0, 6.283, true] },
  ellipse: { args: [5, 5, 3, 2, 0, 0, 1], recorded: [5, 5, 3, 2, 0, 0, 1] },
  rect: { args: [0, 0, 10, 10], recorded: [0, 0, 10, 10] },
  roundRect: { args: [0, 0, 10, 10, [2, 3.33333]], recorded: [0, 0, 10, 10, [2, 3.333]] },
  fill: { args: ['evenodd'], recorded: ['evenodd'] },
  stroke: { args: [], recorded: [] },
  clip: { args: [], recorded: [] },
  fillRect: { args: [1, 2, 3, 4], recorded: [1, 2, 3, 4] },
  strokeRect: { args: [1, 2, 3, 4], recorded: [1, 2, 3, 4] },
  clearRect: { args: [0, 0, 300, 150], recorded: [0, 0, 300, 150] },
  fillText: { args: ['Close', 4, 12, 80], recorded: ['Close', 4, 12, 80] },
  measureText: { args: ['Close'], recorded: ['Close'] },
  createLinearGradient: { args: [0, 0, 0, 100], recorded: [0, 0, 0, 100] },
};

/** Calls `method` on `ctx` with `args`, as a painter would. */
function invoke(ctx: Ctx2D, method: Ctx2DMethod, args: readonly unknown[]): unknown {
  return Reflect.apply(ctx[method], ctx, [...args]);
}

/** A small painter: a filled, clipped, dashed and labelled box. */
function paintBox(ctx: Ctx2D): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(10, 10, 80, 40);
  ctx.clip();
  const gradient = ctx.createLinearGradient(0, 10, 0, 50);
  gradient.addColorStop(0, '#30d158');
  gradient.addColorStop(1, 'rgba(48, 209, 88, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(10, 10, 80, 40);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  ctx.strokeRect(10.5, 10.5, 79, 39);
  ctx.font = '11px Inter';
  ctx.textAlign = 'right';
  const label = 'High 101.25';
  ctx.fillText(label, 90 - ctx.measureText(label).width, 30);
  ctx.restore();
}

describe('RecordingContext', () => {
  it('records every Ctx2D method with its arguments, rounded to 1e-3', () => {
    expect(Object.keys(CALLS).sort()).toEqual([...CTX2D_METHODS].sort());
    for (const method of CTX2D_METHODS) {
      const ctx = new RecordingContext();
      const { args, recorded } = CALLS[method];
      invoke(ctx, method, args);
      expect(ctx.displayList(), method).toEqual([{ op: method, args: recorded }]);
    }
  });

  it('records every property a painter sets, and reads back what is in force', () => {
    const ctx = new RecordingContext();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = '#26a69a';
    ctx.strokeStyle = '#ef5350';
    ctx.lineWidth = 2.00001;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'bevel';
    ctx.miterLimit = 4;
    ctx.lineDashOffset = 1.5;
    ctx.font = 'bold 12px Inter';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    expect(ctx.displayList().map((entry) => ('prop' in entry ? entry.prop : null))).toEqual([
      ...CTX2D_PROPERTIES,
    ]);
    expect(ctx.displayList()[3]).toEqual({ op: 'set', prop: 'lineWidth', value: 2 });
    expect([ctx.globalAlpha, ctx.fillStyle, ctx.lineWidth, ctx.font, ctx.textBaseline]).toEqual([
      0.5,
      '#26a69a',
      2.00001,
      'bold 12px Inter',
      'middle',
    ]);
  });

  it('starts from a fresh canvas state', () => {
    const ctx = new RecordingContext();
    expect([ctx.globalAlpha, ctx.fillStyle, ctx.strokeStyle, ctx.lineWidth]).toEqual([
      1,
      '#000000',
      '#000000',
      1,
    ]);
    expect([ctx.lineCap, ctx.lineJoin, ctx.miterLimit, ctx.lineDashOffset]).toEqual([
      'butt',
      'miter',
      10,
      0,
    ]);
    expect([ctx.font, ctx.textAlign, ctx.textBaseline]).toEqual([
      '10px sans-serif',
      'start',
      'alphabetic',
    ]);
    expect(ctx.currentTransform()).toEqual([1, 0, 0, 1, 0, 0]);
    expect(ctx.lineDash()).toEqual([]);
    expect(ctx.saveDepth()).toBe(0);
  });

  it('tracks save and restore, nested, the transform and the dash included', () => {
    const ctx = new RecordingContext();
    ctx.fillStyle = '#111111';
    ctx.save();
    ctx.fillStyle = '#222222';
    ctx.translate(10, 0);
    ctx.setLineDash([2, 2]);
    ctx.save();
    ctx.globalAlpha = 0.25;
    ctx.scale(2, 2);
    expect(ctx.saveDepth()).toBe(2);
    expect(ctx.currentTransform()).toEqual([2, 0, 0, 2, 10, 0]);
    ctx.restore();
    expect([ctx.globalAlpha, ctx.fillStyle]).toEqual([1, '#222222']);
    expect(ctx.currentTransform()).toEqual([1, 0, 0, 1, 10, 0]);
    expect(ctx.lineDash()).toEqual([2, 2]);
    ctx.restore();
    expect(ctx.fillStyle).toBe('#111111');
    expect(ctx.currentTransform()).toEqual([1, 0, 0, 1, 0, 0]);
    expect(ctx.lineDash()).toEqual([]);
    expect(ctx.saveDepth()).toBe(0);
    // A restore with nothing saved changes nothing, as a browser's does.
    ctx.restore();
    expect(ctx.fillStyle).toBe('#111111');
    expect(ctx.displayList().filter((entry) => entry.op === 'restore')).toHaveLength(3);
  });

  it('composes transforms as the canvas does: the newest applies first', () => {
    const ctx = new RecordingContext();
    ctx.translate(100, 50);
    ctx.rotate(Math.PI / 2);
    ctx.scale(2, 3);
    const [a, b, c, d, e, f] = ctx.currentTransform();
    // A point (1, 1) is scaled to (2, 3), turned a quarter to (-3, 2), then moved to (97, 52).
    expect(a * 1 + c * 1 + e).toBeCloseTo(97, 12);
    expect(b * 1 + d * 1 + f).toBeCloseTo(52, 12);
    ctx.transform(1, 0, 0, 1, 1, 0);
    expect(ctx.currentTransform()[4]).toBeCloseTo(100, 12);
    expect(ctx.currentTransform()[5]).toBeCloseTo(52, 12);
    ctx.setTransform(2, 0, 0, 2, 7, 8);
    expect(ctx.currentTransform()).toEqual([2, 0, 0, 2, 7, 8]);
    ctx.resetTransform();
    expect(ctx.currentTransform()).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('records the values a browser ignores and leaves its state alone', () => {
    const ctx = new RecordingContext();
    ctx.lineWidth = 0;
    ctx.lineWidth = -1;
    ctx.globalAlpha = 2;
    ctx.miterLimit = Number.NaN;
    ctx.setLineDash([1, -1]);
    ctx.translate(Number.POSITIVE_INFINITY, 0);
    expect([ctx.lineWidth, ctx.globalAlpha, ctx.miterLimit]).toEqual([1, 1, 10]);
    expect(ctx.lineDash()).toEqual([]);
    expect(ctx.currentTransform()).toEqual([1, 0, 0, 1, 0, 0]);
    expect(ctx.displayList()).toEqual([
      { op: 'set', prop: 'lineWidth', value: 0 },
      { op: 'set', prop: 'lineWidth', value: -1 },
      { op: 'set', prop: 'globalAlpha', value: 2 },
      { op: 'set', prop: 'miterLimit', value: 'NaN' },
      { op: 'setLineDash', args: [[1, -1]] },
      { op: 'translate', args: ['Infinity', 0] },
    ]);
  });

  it('repeats an odd dash list, as the canvas specifies', () => {
    const ctx = new RecordingContext();
    ctx.setLineDash([5, 1, 2]);
    expect(ctx.lineDash()).toEqual([5, 1, 2, 5, 1, 2]);
  });

  it('describes a gradient by its line and stops, and refuses a stop after it is assigned', () => {
    const ctx = new RecordingContext();
    const gradient = ctx.createLinearGradient(0, 0, 0, 10.0004);
    gradient.addColorStop(0, '#fff');
    gradient.addColorStop(0.5, '#000');
    ctx.strokeStyle = gradient;
    expect(ctx.displayList()[1]).toEqual({
      op: 'set',
      prop: 'strokeStyle',
      value: {
        linearGradient: [0, 0, 0, 10],
        stops: [
          [0, '#fff'],
          [0.5, '#000'],
        ],
      },
    });
    expect(ctx.strokeStyle).toBe(gradient);
    expect(() => gradient.addColorStop(1, '#f00')).toThrow(/Add every colour stop/);
  });

  it('refuses a paint it cannot describe', () => {
    const ctx = new RecordingContext();
    const pattern = {} as CanvasPattern;
    expect(() => {
      ctx.fillStyle = pattern;
    }).toThrow(TypeError);
    expect(ctx.displayList()).toEqual([]);
    expect(ctx.fillStyle).toBe('#000000');
  });

  it('measures text with the fixed-advance model in the font in force', () => {
    const ctx = new RecordingContext();
    // 0.6 of the canvas default's 10 px a character, rounded as the display list is.
    expect(FIXED_ADVANCE).toEqual({ advance: 0.6, ascent: 0.8, descent: 0.2, defaultSize: 10 });
    expect(ctx.measureText('abc').width).toBe(18);
    ctx.font = 'bold 12px Inter';
    const metrics = ctx.measureText('1,234.5');
    expect(metrics).toEqual({
      width: 50.4,
      actualBoundingBoxAscent: 9.6,
      actualBoundingBoxDescent: 2.4,
      fontBoundingBoxAscent: 9.6,
      fontBoundingBoxDescent: 2.4,
    });
    // Code points, not UTF-16 units: an astral character advances once.
    expect(fixedAdvanceMetrics('𝄞', '10px x').width).toBe(6);
    expect(fixedAdvanceMetrics('', '13.5px x').width).toBe(0);
    expect(fixedAdvanceMetrics('a', 'italic Inter').width).toBe(6);
  });

  it('gives the same display list for the same painting, and a stable snapshot', () => {
    const first = new RecordingContext();
    const second = new RecordingContext();
    paintBox(first);
    paintBox(second);
    expect(first.displayList()).toEqual(second.displayList());
    expect(JSON.stringify(first.displayList())).toBe(JSON.stringify(second.displayList()));
    expect(first.saveDepth()).toBe(0);
    expect(displayListText(normalizeDisplayList(first.displayList()))).toMatchInlineSnapshot(`
      "save()
      beginPath()
      rect(10, 10, 80, 40)
      clip()
      createLinearGradient(0, 10, 0, 50)
      fillStyle = {"linearGradient":[0,10,0,50],"stops":[[0,"#30d158"],[1,"rgba(48, 209, 88, 0)"]]}
      fillRect(10, 10, 80, 40)
      setLineDash([4,4])
      strokeStyle = "#ffffff"
      strokeRect(10.5, 10.5, 79, 39)
      font = "11px Inter"
      textAlign = "right"
      fillText("High 101.25", 17.4, 30)
      restore()"
    `);
  });

  it('hands out copies of its list', () => {
    const ctx = new RecordingContext();
    ctx.beginPath();
    const list = ctx.displayList();
    ctx.stroke();
    expect(list).toHaveLength(1);
    expect(ctx.displayList()).toHaveLength(2);
  });
});
