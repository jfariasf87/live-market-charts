// Ported from DegenView src/ui/shortcut.rs (tests) (GPL-3.0-only).
// The drawing shortcuts as DegenView's table resolves them: the tool hotkeys, undo and redo,
// duplicate and hide drawings, on a Mac and elsewhere, with their exact modifiers, and an Option
// chord found by the key's place on the keyboard.
import { toolHotkey } from '@md/core/drawing/style';
import { V1_DRAWING_TOOL_IDS } from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import {
  DUPLICATE_DRAWING,
  drawingShortcut,
  HIDE_DRAWINGS,
  type KeyPress,
  pressed,
  REDO,
  shortcutLabel,
  toolShortcut,
  UNDO,
} from './shortcuts.ts';

/** A key press: `key` as the layout gives it, at the place of `code`. */
function key(
  letter: string,
  modifiers: Partial<KeyPress> = {},
  code = `Key${letter.toUpperCase()}`,
): KeyPress {
  return {
    key: letter,
    code,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...modifiers,
  };
}

/** What a Mac reports for ⌘ held. */
const cmd = { metaKey: true } as const;
/** What Windows and Linux report for Ctrl held. */
const ctrl = { ctrlKey: true } as const;

describe('the drawing shortcuts (shortcut.rs)', () => {
  it('every_tool_with_a_hotkey_has_a_shortcut_and_the_two_agree', () => {
    for (const tool of V1_DRAWING_TOOL_IDS) {
      const shortcut = toolShortcut(tool);
      const letter = toolHotkey(tool);
      expect(shortcut !== null, tool).toBe(letter !== undefined);
      if (shortcut !== null && letter !== undefined) {
        // Alt (Option) and the letter, spelled the same on both platforms.
        expect(shortcutLabel(shortcut, true).endsWith(letter), tool).toBe(true);
        expect(shortcutLabel(shortcut, true).startsWith('⌥'), tool).toBe(true);
        expect(shortcutLabel(shortcut, false), tool).toBe(`Alt+${letter}`);
        // And it arms that tool.
        expect(drawingShortcut(key(letter.toLowerCase(), { altKey: true }), false)).toEqual({
          kind: 'tool',
          tool,
        });
      }
    }
  });

  it('labels_follow_each_platform', () => {
    expect(shortcutLabel(UNDO, true)).toBe('⌘Z');
    expect(shortcutLabel(UNDO, false)).toBe('Ctrl+Z');
    expect(shortcutLabel(REDO, true)).toBe('⇧⌘Z');
    expect(shortcutLabel(REDO, false)).toBe('Ctrl+Y');
    expect(shortcutLabel(DUPLICATE_DRAWING, true)).toBe('⌘D');
    expect(shortcutLabel(HIDE_DRAWINGS, true)).toBe('⌃⌥H');
    expect(shortcutLabel(HIDE_DRAWINGS, false)).toBe('Ctrl+Alt+H');
  });

  it('extra_modifiers_do_not_trigger', () => {
    expect(pressed(UNDO, key('z', { ...ctrl, altKey: true }), false)).toBe(false);
    expect(pressed(UNDO, key('Z', { ...ctrl, shiftKey: true }), false)).toBe(false);
    expect(pressed(REDO, key('Z', { ...ctrl, shiftKey: true }), false)).toBe(true);
    expect(pressed(REDO, key('y', ctrl), false)).toBe(true);
    expect(pressed(REDO, key('y', cmd), true)).toBe(false);
    // ⌘ on a Mac, Ctrl elsewhere: each is the other's plain key.
    expect(pressed(UNDO, key('z', cmd), true)).toBe(true);
    expect(pressed(UNDO, key('z', ctrl), true)).toBe(false);
    expect(pressed(UNDO, key('z', cmd), false)).toBe(false);
    // A tool's letter without Alt is a letter typed, and with Ctrl too it is no hotkey.
    expect(drawingShortcut(key('t'), false)).toBeNull();
    expect(drawingShortcut(key('t', { altKey: true, ...ctrl }), false)).toBeNull();
  });

  it('an_option_chord_is_found_by_the_keys_position_when_option_changes_the_letter', () => {
    // The layout turned Option+T into a symbol.
    expect(drawingShortcut(key('†', { altKey: true }, 'KeyT'), true)).toEqual({
      kind: 'tool',
      tool: 'trend_line',
    });
    expect(drawingShortcut(key('ﬁ', { altKey: true }, 'KeyF'), true)).toEqual({
      kind: 'tool',
      tool: 'fib_retracement',
    });
    // Another key's place does not match, and a chord without Option keeps going by the letter
    // the layout gives.
    expect(drawingShortcut(key('†', { altKey: true }, 'KeyP'), true)).toBeNull();
    expect(pressed(UNDO, key('ö', cmd, 'KeyZ'), true)).toBe(false);
    expect(drawingShortcut(key('†', {}, 'KeyT'), true)).toBeNull();
  });

  it('reads each action off its chord', () => {
    expect(drawingShortcut(key('z', ctrl), false)).toEqual({ kind: 'undo' });
    expect(drawingShortcut(key('Z', { ...ctrl, shiftKey: true }), false)).toEqual({ kind: 'redo' });
    expect(drawingShortcut(key('y', ctrl), false)).toEqual({ kind: 'redo' });
    expect(drawingShortcut(key('d', cmd), true)).toEqual({ kind: 'duplicate' });
    expect(drawingShortcut(key('˙', { ctrlKey: true, altKey: true }, 'KeyH'), true)).toEqual({
      kind: 'hide_all',
    });
  });
});
