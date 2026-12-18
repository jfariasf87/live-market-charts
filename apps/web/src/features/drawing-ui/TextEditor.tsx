// Ported from DegenView src/ui/drawing/layer/text_edit.rs (`begin_text_edit`,
// `show_text_editor`, `TextEditing`) (GPL-3.0-only).
// A drawing's text typed where it sits: a real text field over the text's place (so selection,
// the clipboard and input methods are the browser's), opened by a click on the text or its "Add
// text", the toolbar's or the menu's Add text, or a text-first tool just placed. Return, or
// leaving the field, keeps the text; Shift+Return adds a line; Escape drops the edit and is spent
// on it. The edit is one command when it ends: one undo step, nothing written while typing, and
// the chart's keys and shortcuts leave the field's keys alone. A text-first drawing is made only
// with its text, so a cancelled or empty one leaves nothing behind.
import type { TextEditRequest } from '@md/chart/api';
import { withDrawingText } from '@md/core/drawing/model';
import { resolveDrawingStyle } from '@md/core/drawing/style';
import { isReadableDrawing } from '@md/protocol/drawing';
import { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { type DrawingUi, useDrawingUi } from './context.tsx';
import { editorWidth } from './place.ts';

/** What keeping `text` for `request` does: the drawing made with it, or its text changed. */
export function keepText(ui: DrawingUi, request: TextEditRequest, text: string): void {
  const session = ui.session;
  if (session === null) return;
  if (request.isNew) {
    if (text.trim() === '') return;
    const drawing = withDrawingText(request.drawing, text);
    if (ui.apply([{ kind: 'create', drawing, index: session.drawings.length }])) {
      ui.select([drawing.id]);
    }
    return;
  }
  const stored = session.drawings.find((row) => row.id === request.drawing.id);
  if (stored === undefined || !isReadableDrawing(stored)) return;
  const previous = stored.text ?? '';
  const kept = withDrawingText(request.drawing, text).text ?? '';
  if (kept === previous) return;
  ui.apply([{ kind: 'retext', id: request.drawing.id, text: kept, previous }]);
}

/** The editor of one request. */
function Editor({ ui, request }: { readonly ui: DrawingUi; readonly request: TextEditRequest }) {
  const m = useMessages();
  const [text, setText] = useState(request.isNew ? '' : (request.drawing.text ?? ''));
  const done = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const style = resolveDrawingStyle(request.drawing.style).text;
  const width = editorWidth(request.box);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    if (keep) keepText(ui, request, text);
    ui.editText(null);
  };
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const lines = Math.min(Math.max(text.split('\n').length, 1), 8);
  return (
    <textarea
      ref={field}
      aria-label={request.isNew ? m.drawing.textEditor.newText : m.drawing.textEditor.text}
      value={text}
      rows={lines}
      spellCheck
      onChange={(event) => setText(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        // The field's keys are its own: the chart and the shortcuts never see them.
        event.stopPropagation();
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          finish(true);
        }
      }}
      className="absolute z-30 resize-none rounded-md border border-selected-stroke bg-surface px-1.5 py-1 text-text shadow-float outline-none"
      style={{
        left: request.box.x + request.box.width / 2 - width / 2,
        top: request.box.y + request.box.height / 2 - (style.size * 1.25 * lines) / 2 - 5,
        width,
        fontSize: style.size,
        lineHeight: 1.25,
        fontWeight: style.bold ? 600 : 400,
        fontStyle: style.italic ? 'italic' : 'normal',
      }}
    />
  );
}

/** The editor in place, while a drawing's text is being typed. */
export function TextEditor() {
  const ui = useDrawingUi();
  const request = ui.textEdit;
  const drawings = ui.state.drawings;
  // The drawing went from under the edit (deleted, undone): the edit ends with it.
  const gone =
    request !== null && !request.isNew && !drawings.some((row) => row.id === request.drawing.id);
  useEffect(() => {
    if (gone) ui.editText(null);
  }, [gone, ui]);
  if (request === null || gone) return null;
  return <Editor key={request.drawing.id} ui={ui} request={request} />;
}
