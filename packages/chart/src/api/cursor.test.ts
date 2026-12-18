// Ported from DegenView src/model/cursor/mod.rs (GPL-3.0-only).
import { Settings } from '@md/protocol/settings';
import { describe, expect, it } from 'vitest';
import {
  CURSOR_LABELS,
  CURSOR_MODES,
  type CursorMode,
  cursorCaps,
  cursorPersists,
  DEFAULT_CURSOR,
  restingCursor,
} from './cursor.ts';

describe('cursor modes', () => {
  it('the_cross_is_the_default_and_nothing_is_called_magic', () => {
    expect(DEFAULT_CURSOR).toBe('cross');
    const labels = CURSOR_MODES.map((mode) => CURSOR_LABELS[mode]);
    expect(labels).toEqual(['Cross', 'Dot', 'Arrow', 'Demonstration', 'Eraser']);
    expect(labels.every((label) => !label.includes('Magic'))).toBe(true);
  });

  it('each_mode_shows_what_its_table_row_says', () => {
    const cross = cursorCaps('cross');
    expect(cross.lines && cross.axisTags && cross.readout).toBe(true);
    expect(cross.pointer).toBe('crosshair');
    const dot = cursorCaps('dot');
    expect(!dot.lines && dot.axisTags && dot.readout).toBe(true);
    expect(dot.pointer).toBe('hidden');
    const arrow = cursorCaps('arrow');
    expect(!arrow.lines && !arrow.axisTags && arrow.readout).toBe(true);
    expect(arrow.pointer).toBe('arrow');
  });

  it('only_the_resting_cursors_persist', () => {
    const kept = CURSOR_MODES.filter((mode) => cursorPersists(mode));
    expect(kept).toEqual(['cross', 'dot', 'arrow']);
    expect(restingCursor('eraser')).toBe('cross');
    expect(restingCursor('demonstration')).toBe('cross');
    expect(restingCursor('dot')).toBe('dot');
  });

  it('the_modes_that_use_the_drag_never_pan_and_only_the_eraser_deletes', () => {
    for (const mode of CURSOR_MODES) {
      const caps = cursorCaps(mode);
      expect(caps.erases, mode).toBe(mode === 'eraser');
      expect(caps.highlights, mode).toBe(mode === 'demonstration');
      const usesTheDrag = mode === 'eraser' || mode === 'demonstration';
      expect(caps.pans, mode).toBe(!usesTheDrag);
      expect(caps.editsDrawings, mode).toBe(caps.pans);
    }
    for (const mode of CURSOR_MODES) {
      // The tooltip is for the modes that leave the press alone.
      expect(cursorCaps(mode).valuesOnHold, mode).toBe(cursorCaps(mode).pans);
    }
    const demonstration = cursorCaps('demonstration');
    expect(!demonstration.lines && !demonstration.axisTags && !demonstration.readout).toBe(true);
    expect(demonstration.pointer).toBe('arrow');
    const eraser = cursorCaps('eraser');
    expect(!eraser.lines && !eraser.axisTags && !eraser.readout).toBe(true);
    expect(eraser.pointer).toBe('crosshair');
  });

  it('a_name_this_version_does_not_know_does_not_decode', () => {
    // The tab's cursor is stored in the app's settings, in these spellings.
    expect(Settings.safeParse({ cursor: 'magic' }).success).toBe(false);
    expect(Settings.parse({ cursor: 'dot' }).cursor).toBe('dot');
    const stored: readonly CursorMode[] = Settings.shape.cursor.unwrap().options;
    expect([...stored].sort()).toEqual([...CURSOR_MODES].sort());
  });
});
