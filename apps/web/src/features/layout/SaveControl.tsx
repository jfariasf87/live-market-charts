// The chart toolbar's Save control, which is also how the layout's saving goes: Saved, Saving…, or
// Unsaved changes (a change waiting for its save, or one whose save failed). A tap, or Ctrl+S (⌘S
// on a Mac) anywhere on the chart page, saves at once instead of after the wait; the shortcut
// never opens the browser's own Save Page. Layouts still save by themselves after a short wait: the
// control shows that they did, and saves now when asked.
import { Check, Save } from 'lucide-react';
import { useEffect } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useLayoutSession } from './context.tsx';
import { isLayoutSaveShortcut, layoutSaveLabel } from './shortcuts.ts';

/** The Save control. */
export function LayoutSaveControl() {
  const m = useMessages();
  const { session, state } = useLayoutSession();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isLayoutSaveShortcut(event)) return;
      event.preventDefault();
      if (!event.repeat) void session.flush();
    };
    globalThis.addEventListener('keydown', onKey);
    return () => globalThis.removeEventListener('keydown', onKey);
  }, [session]);

  const shortcut = layoutSaveLabel();
  if (state.save === 'saving') {
    return (
      <ToolbarButton
        aria-label={m.layout.save.savingAria}
        title={m.layout.save.savingTitle}
        aria-busy
      >
        <LoadingIndicator size={14} />
        <span className="whitespace-nowrap text-caption text-text-secondary">
          {m.common.saving}
        </span>
      </ToolbarButton>
    );
  }
  if (state.save === 'saved') {
    return (
      <ToolbarButton
        aria-label={m.layout.save.savedAria}
        title={m.layout.save.savedTitle(shortcut)}
        disabled
      >
        <Check size={16} aria-hidden />
        <span className="whitespace-nowrap text-caption">{m.common.saved}</span>
      </ToolbarButton>
    );
  }
  return (
    <ToolbarButton
      aria-label={m.layout.save.unsavedAria}
      title={m.layout.save.unsavedTitle(shortcut)}
      onClick={() => void session.flush()}
    >
      <Save size={16} aria-hidden />
      <span className="whitespace-nowrap text-caption">{m.layout.save.unsavedLabel}</span>
    </ToolbarButton>
  );
}
