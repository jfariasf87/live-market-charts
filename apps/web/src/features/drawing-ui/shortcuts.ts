// Ported from DegenView src/ui/shortcut.rs (`Chord`, `Shortcut`, `UNDO`, `REDO`,
// `DUPLICATE_DRAWING`, `HIDE_DRAWINGS`, `TOOL_*`, `tool`) and src/model/drawings/tool.rs
// (`Tool::hotkey`) (GPL-3.0-only).
// The drawing shortcuts, one table resolved per platform, so the key that works and the key a menu
// prints are one chord. On a Mac the primary modifier is ⌘ and Control is ⌃; elsewhere either one
// is Ctrl. A chord matches only its exact modifiers. An Option (Alt) chord is found by the key's
// place on the keyboard (`KeyboardEvent.code`), since Option turns the letter into a symbol; the
// others by the letter the layout gives. Keys typed into a field are the field's (`typing`).
import { toolHotkey } from '@md/core/drawing/style';
import type { V1DrawingToolId } from '@md/protocol/drawing';
import { isApplePlatform } from '../symbol-search/shortcut.ts';

/** A key press as the page sees it: `KeyboardEvent`'s own fields. */
export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

/** One key combination (`Chord`). */
interface Chord {
  /** ⌘ on a Mac, Ctrl elsewhere. */
  readonly primary?: boolean;
  /** A literal Control key (⌃ on a Mac). */
  readonly control?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
  /** The letter, upper case. */
  readonly key: string;
}

/** The chords of an action per platform; the first is the one shown (`Shortcut`). */
interface Shortcut {
  readonly mac: readonly Chord[];
  readonly other: readonly Chord[];
}

const both = (chords: readonly Chord[]): Shortcut => ({ mac: chords, other: chords });

export const UNDO: Shortcut = both([{ primary: true, key: 'Z' }]);
export const REDO: Shortcut = {
  mac: [{ primary: true, shift: true, key: 'Z' }],
  other: [
    { primary: true, key: 'Y' },
    { primary: true, shift: true, key: 'Z' },
  ],
};
/** Duplicates the selected drawings. */
export const DUPLICATE_DRAWING: Shortcut = both([{ primary: true, key: 'D' }]);
/** Hides or shows every drawing on the chart. */
export const HIDE_DRAWINGS: Shortcut = both([{ control: true, alt: true, key: 'H' }]);

/** The tool a hotkey letter arms with Alt (Option): `toolHotkey`'s letters (`TOOL_*`). */
const TOOL_LETTERS = ['T', 'H', 'J', 'V', 'C', 'F'] as const;
const TOOL_SHORTCUTS: ReadonlyMap<string, Shortcut> = new Map(
  TOOL_LETTERS.map((letter) => [letter, both([{ alt: true, key: letter }])]),
);

/** The shortcut that arms `tool`, for the tools that have one (`shortcut::tool`). */
export function toolShortcut(tool: V1DrawingToolId): Shortcut | null {
  const letter = toolHotkey(tool);
  return letter === undefined ? null : (TOOL_SHORTCUTS.get(letter) ?? null);
}

/** The tools that have a hotkey, by it. */
function toolOfLetter(letter: string): V1DrawingToolId | null {
  const tools: readonly V1DrawingToolId[] = [
    'trend_line',
    'horizontal_line',
    'horizontal_ray',
    'vertical_line',
    'crossline',
    'fib_retracement',
  ];
  return tools.find((tool) => toolHotkey(tool) === letter) ?? null;
}

/** The letter a key press is, by the layout or, for an Option chord, by its place. */
function letterOf(press: KeyPress, byPlace: boolean): string {
  if (byPlace) {
    const place = /^Key([A-Z])$/.exec(press.code);
    if (place !== null) return place[1] ?? '';
  }
  return press.key.length === 1 ? press.key.toUpperCase() : press.key;
}

/** Whether `press` is exactly `chord` (`Chord::matches`). Extra modifiers do not match. */
function matches(chord: Chord, press: KeyPress, mac: boolean): boolean {
  if (press.altKey !== (chord.alt === true) || press.shiftKey !== (chord.shift === true)) {
    return false;
  }
  if (letterOf(press, chord.alt === true) !== chord.key) return false;
  if (mac)
    return press.metaKey === (chord.primary === true) && press.ctrlKey === (chord.control === true);
  return press.ctrlKey === (chord.primary === true || chord.control === true) && !press.metaKey;
}

/** Whether `press` is one of `shortcut`'s chords on this platform (`Shortcut::matches_for`). */
export function pressed(shortcut: Shortcut, press: KeyPress, mac = isApplePlatform()): boolean {
  return (mac ? shortcut.mac : shortcut.other).some((chord) => matches(chord, press, mac));
}

/** The chord as the system writes it: `⌥T`, `⇧⌘Z`, `Ctrl+Shift+Z` (`Chord::label`). */
export function shortcutLabel(shortcut: Shortcut, mac = isApplePlatform()): string {
  const chord = (mac ? shortcut.mac : shortcut.other)[0];
  if (chord === undefined) return '';
  if (mac) {
    // The system's own order: ⌃ ⌥ ⇧ ⌘.
    const glyphs = [
      chord.control === true ? '⌃' : '',
      chord.alt === true ? '⌥' : '',
      chord.shift === true ? '⇧' : '',
      chord.primary === true ? '⌘' : '',
    ];
    return `${glyphs.join('')}${chord.key}`;
  }
  const parts: string[] = [];
  if (chord.primary === true || chord.control === true) parts.push('Ctrl');
  if (chord.shift === true) parts.push('Shift');
  if (chord.alt === true) parts.push('Alt');
  parts.push(chord.key);
  return parts.join('+');
}

/** What a drawing shortcut asks for. */
export type DrawingShortcut =
  | { readonly kind: 'undo' }
  | { readonly kind: 'redo' }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'hide_all' }
  | { readonly kind: 'tool'; readonly tool: V1DrawingToolId };

/** The drawing shortcut `press` is, if any. */
export function drawingShortcut(press: KeyPress, mac = isApplePlatform()): DrawingShortcut | null {
  if (pressed(UNDO, press, mac)) return { kind: 'undo' };
  if (pressed(REDO, press, mac)) return { kind: 'redo' };
  if (pressed(DUPLICATE_DRAWING, press, mac)) return { kind: 'duplicate' };
  if (pressed(HIDE_DRAWINGS, press, mac)) return { kind: 'hide_all' };
  for (const letter of TOOL_LETTERS) {
    const shortcut = TOOL_SHORTCUTS.get(letter);
    const tool = toolOfLetter(letter);
    if (shortcut !== undefined && tool !== null && pressed(shortcut, press, mac)) {
      return { kind: 'tool', tool };
    }
  }
  return null;
}

/** Whether a key press is typing: a field or an editable element has the keyboard. */
export function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}
