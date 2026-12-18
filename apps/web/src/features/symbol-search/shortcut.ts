// Ported from DegenView src/ui/shortcut.rs (`SYMBOL_SEARCH`, `Chord::primary`, `label`)
// (GPL-3.0-only).
// ⌘K on a Mac (and an iPad with a keyboard), Ctrl+K elsewhere, opens the picker. On a Mac, Ctrl+K
// stays the text fields' own (it deletes to the end of the line).

/** Whether the page runs on Apple's systems, whose primary modifier is ⌘. */
export function isApplePlatform(): boolean {
  return /Mac|iPhone|iPad|iPod/.test(globalThis.navigator?.platform ?? '');
}

/** Whether `event` is the picker's shortcut: the primary modifier and K, nothing else. */
export function isPickerShortcut(event: KeyboardEvent, apple = isApplePlatform()): boolean {
  if (event.altKey || event.shiftKey) return false;
  const primary = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  // The key K, or the key where K is on a layout that has no latin letters.
  const k =
    event.key.toLowerCase() === 'k' || (event.code === 'KeyK' && !/^[a-z]$/i.test(event.key));
  return primary && k;
}

/** The shortcut as the system writes it: `⌘K` or `Ctrl+K`. */
export function pickerShortcutLabel(apple = isApplePlatform()): string {
  return apple ? '⌘K' : 'Ctrl+K';
}
