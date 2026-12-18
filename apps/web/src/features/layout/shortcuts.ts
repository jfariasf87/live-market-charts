// Platform-aware keyboard shortcut matching for layout undo, redo and save.
// Matches exact modifiers: Cmd+Z / Shift+Cmd+Z / Cmd+S on Apple platforms, Ctrl+Z / Ctrl+Shift+Z /
// Ctrl+Y / Ctrl+S elsewhere. Undo and redo ignore presses while a text field, menu, or dialog holds
// the keyboard.
import { isApplePlatform } from '../symbol-search/shortcut.ts';

export interface LayoutKeyPress {
  readonly key: string;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}

export type LayoutUndoShortcut = 'undo' | 'redo';

/** Returns `'undo'`, `'redo'`, or `null` for `press`. */
export function layoutUndoShortcut(
  press: LayoutKeyPress,
  mac = isApplePlatform(),
): LayoutUndoShortcut | null {
  if (press.altKey) return null;
  const letter = press.key.length === 1 ? press.key.toUpperCase() : press.key;
  if (mac) {
    if (!press.metaKey || press.ctrlKey) return null;
    if (letter === 'Z' && !press.shiftKey) return 'undo';
    if (letter === 'Z' && press.shiftKey) return 'redo';
    return null;
  }
  if (!press.ctrlKey || press.metaKey) return null;
  if (letter === 'Z' && !press.shiftKey) return 'undo';
  if (letter === 'Z' && press.shiftKey) return 'redo';
  if (letter === 'Y' && !press.shiftKey) return 'redo';
  return null;
}

/** Label shown in tooltips for layout undo/redo buttons. */
export function layoutUndoLabel(kind: LayoutUndoShortcut, mac = isApplePlatform()): string {
  if (kind === 'undo') return mac ? '⌘Z' : 'Ctrl+Z';
  return mac ? '⇧⌘Z' : 'Ctrl+Shift+Z';
}

/** Whether a key press saves the layout: ⌘S on Apple platforms, Ctrl+S elsewhere, no other key. */
export function isLayoutSaveShortcut(press: LayoutKeyPress, mac = isApplePlatform()): boolean {
  if (press.altKey || press.shiftKey || press.key.toUpperCase() !== 'S') return false;
  return mac ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
}

/** Label shown in the Save control's tooltip. */
export function layoutSaveLabel(mac = isApplePlatform()): string {
  return mac ? '⌘S' : 'Ctrl+S';
}

/** Whether a text input or editable element owns the keyboard. */
export function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

/** Whether a floating menu, dialog, or listbox owns the keyboard. */
export function isPopupTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"]') !== null
  );
}
