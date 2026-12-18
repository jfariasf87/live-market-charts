// What the pieces floating over the chart share: following the chart's view as it moves, knowing
// a press is held on it (nothing floats over a gesture in progress), and where a drawing's text is
// typed when the toolbar or the menu asks for it.
import type { TextEditRequest } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { CAPS, capsHas, toolCaps } from '@md/core/drawing/style';
import type { Drawing } from '@md/protocol/drawing';
import { useEffect, useReducer, useState } from 'react';
import type { DrawingUi } from './context.tsx';

/** Paints again whenever the chart's view moves, so what floats follows its drawing. */
export function useChartTick(chart: ChartEngine | null): void {
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (chart === null) return;
    let frame = 0;
    const schedule = () => {
      if (frame !== 0) return;
      frame = globalThis.requestAnimationFrame(() => {
        frame = 0;
        tick();
      });
    };
    const stop = chart.on('viewportChanged', schedule);
    return () => {
      stop();
      if (frame !== 0) globalThis.cancelAnimationFrame(frame);
    };
  }, [chart]);
}

/** Whether a press is held on the chart's host: a drag, a placement or a sweep may be under way. */
export function usePressing(host: HTMLElement | null): boolean {
  const [pressing, setPressing] = useState(false);
  useEffect(() => {
    if (host === null) return;
    const down = () => setPressing(true);
    const up = () => setPressing(false);
    host.addEventListener('pointerdown', down);
    globalThis.addEventListener('pointerup', up);
    globalThis.addEventListener('pointercancel', up);
    return () => {
      host.removeEventListener('pointerdown', down);
      globalThis.removeEventListener('pointerup', up);
      globalThis.removeEventListener('pointercancel', up);
    };
  }, [host]);
  return pressing;
}

/**
 * The editor in place for `drawing`'s text, as a click on its text would open it; `null` for a
 * locked drawing, one whose text is not typed in place, or one whose text has no place on screen.
 */
export function textRequestOf(ui: DrawingUi, drawing: Drawing): TextEditRequest | null {
  if (drawing.locked === true || !capsHas(toolCaps(drawing.tool), CAPS.INLINE_TEXT)) return null;
  const ctx = ui.context();
  if (ctx === null) return null;
  const controller = ui.layer.controller;
  const spec = controller.specOf(drawing);
  const geometry = controller.geometry(drawing, ctx);
  const box = spec?.textBox === undefined || geometry === null ? null : spec.textBox(geometry);
  return box === null ? null : { drawing, isNew: false, box };
}
