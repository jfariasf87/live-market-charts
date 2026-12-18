// Test support for the annotation and forecast tools: readers of what a tool painted into a
// recording context, in the numbers the recording keeps. Only tests import this file.
import type { Point, RecordingContext, Rect } from '@md/chart/api';
import { gather } from '@md/chart/testing';

/** A number as the recording keeps it: to a thousandth. */
export function shown(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

export function shownPoint(point: Point): Point {
  return { x: shown(point.x), y: shown(point.y) };
}

/** Every fill painted: its colour and the path it filled. */
export function fills(rec: RecordingContext): { color: string; points: Point[] }[] {
  const out: { color: string; points: Point[] }[] = [];
  let color = '';
  const saved: string[] = [];
  let points: Point[] = [];
  for (const entry of rec.displayList()) {
    if (entry.op === 'set') {
      if (entry.prop === 'fillStyle') color = String(entry.value);
      continue;
    }
    const [x, y] = entry.args as number[];
    if (entry.op === 'save') saved.push(color);
    else if (entry.op === 'restore') color = saved.pop() ?? color;
    else if (entry.op === 'beginPath') points = [];
    else if (entry.op === 'moveTo' || entry.op === 'lineTo') points.push({ x: x ?? 0, y: y ?? 0 });
    else if (entry.op === 'fill') out.push({ color, points });
  }
  return out;
}

/** Every rounded rectangle traced: the plates and cards a tool painted. */
export function roundRects(rec: RecordingContext): Rect[] {
  return rec.displayList().flatMap((entry) =>
    entry.op === 'roundRect'
      ? [
          {
            x: Number(entry.args[0]),
            y: Number(entry.args[1]),
            width: Number(entry.args[2]),
            height: Number(entry.args[3]),
          },
        ]
      : [],
  );
}

/**
 * The words painted, each with the state it was set in and put where it lands on the canvas: a
 * block of text is drawn about its own centre, so what `gather` reads is relative to that.
 */
export function words(rec: RecordingContext) {
  const offsets: Point[] = [];
  const saved: Point[] = [];
  let origin: Point = { x: 0, y: 0 };
  for (const entry of rec.displayList()) {
    if (entry.op === 'save') saved.push(origin);
    else if (entry.op === 'restore') origin = saved.pop() ?? origin;
    else if (entry.op === 'translate') {
      origin = { x: origin.x + Number(entry.args[0]), y: origin.y + Number(entry.args[1]) };
    } else if (entry.op === 'fillText') offsets.push(origin);
  }
  return gather(rec.displayList()).texts.map((text, index) => ({
    ...text,
    x: shown(text.x + (offsets[index]?.x ?? 0)),
    y: shown(text.y + (offsets[index]?.y ?? 0)),
  }));
}
