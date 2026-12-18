// CodeMirror 6 wrapper for Pine Script using `@md/pine-lang`.
// What `@md/pine-lang` asks of an editor that uses it:
// - returns a stable `BuiltinCatalog` object and dispatches an empty transaction (`view.dispatch({})`)
//   when the catalog changes;
// - passes LF text to `diagnose`, which never rejects;
// - styles tokens strictly via `.cm-pine-<role>` classes (never `defaultHighlightStyle`).
import { closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentSelection,
  indentWithTab,
} from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { linter, lintGutter, lintKeymap } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { pine } from '@md/pine-lang/language';
import { toLintDiagnostics } from '@md/pine-lang/lint';
import type { BuiltinCatalog, Diagnostic } from '@md/protocol/pine';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import type { ResolvedTheme } from '../../app/theme.ts';
import { pineEditorTheme } from './editorTheme.ts';
import { diagnosticOffset } from './problems.ts';

export interface CursorPosition {
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

export interface PineCodeEditorHandle {
  /** Moves the cursor to `diagnostic`, scrolls it into view, focuses the editor, and returns the offset. */
  reveal(diagnostic: Diagnostic): number;
  /** Returns the primary cursor's current 1-based line, 1-based column, and UTF-16 offset. */
  getCursor(): CursorPosition;
  /** Returns the underlying CodeMirror view, or `null` before mount. */
  getView(): EditorView | null;
}

export interface PineCodeEditorProps {
  /** Identity of the currently open script; changing it resets the editor's undo history. */
  readonly scriptId: string;
  /** Current document text (LF line endings). */
  readonly value: string;
  /** Stable catalog object for syntax classification and completion. */
  readonly catalog: BuiltinCatalog;
  /** Resolved light or dark app theme. */
  readonly theme: ResolvedTheme;
  /** Called whenever the user edits the document. */
  readonly onChange: (nextValue: string) => void;
  /** Called to produce compile/runtime diagnostics; must never reject. */
  readonly diagnose: (source: string) => Promise<Diagnostic[]>;
  /** Called when the cursor moves. */
  readonly onCursorChange?: (pos: CursorPosition) => void;
  /** Optional custom lint delay in ms (defaults to `@md/pine-lang`'s 300 ms). */
  readonly lintDelayMs?: number;
}

function cursorOf(state: EditorState): CursorPosition {
  const offset = state.selection.main.head;
  const line = state.doc.lineAt(offset);
  return {
    line: line.number,
    column: offset - line.from + 1,
    offset,
  };
}

export const PineCodeEditor = forwardRef<PineCodeEditorHandle, PineCodeEditorProps>(
  function PineCodeEditor(
    { scriptId, value, catalog, theme, onChange, diagnose, onCursorChange, lintDelayMs },
    ref,
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const themeCompartmentRef = useRef(new Compartment());

    // Keep stable refs so CodeMirror extensions never capture stale callbacks or recreate state.
    const catalogRef = useRef<BuiltinCatalog>(catalog);
    const onChangeRef = useRef(onChange);
    const diagnoseRef = useRef(diagnose);
    const onCursorChangeRef = useRef(onCursorChange);
    const lintDelayRef = useRef(lintDelayMs);
    const initialValueRef = useRef(value);
    const initialThemeRef = useRef(theme);
    const activeScriptIdRef = useRef(scriptId);

    onChangeRef.current = onChange;
    diagnoseRef.current = diagnose;
    onCursorChangeRef.current = onCursorChange;
    lintDelayRef.current = lintDelayMs;
    initialValueRef.current = value;
    initialThemeRef.current = theme;

    const buildExtensions = (): Extension[] => {
      const safeDiagnose = async (source: string): Promise<Diagnostic[]> => {
        try {
          return await diagnoseRef.current(source);
        } catch {
          // `diagnose` must never reject into CodeMirror's linter.
          return [];
        }
      };

      const customDelay = lintDelayRef.current;
      const pineExtensions =
        customDelay === undefined
          ? pine({
              catalog: () => catalogRef.current,
              diagnose: safeDiagnose,
            })
          : [
              ...pine({ catalog: () => catalogRef.current }),
              linter(
                async (view) => {
                  const source = view.state.doc.toString();
                  const diagnostics = await safeDiagnose(source);
                  return toLintDiagnostics(source, diagnostics);
                },
                { delay: customDelay },
              ),
            ];

      return [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        bracketMatching(),
        highlightSelectionMatches(),
        lintGutter(),
        ...pineExtensions,
        keymap.of([
          {
            key: 'Shift-Alt-f',
            run: indentSelection,
          },
          indentWithTab,
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...lintKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        themeCompartmentRef.current.of(pineEditorTheme(initialThemeRef.current)),
        EditorView.contentAttributes.of({
          'aria-label': 'Pine Script editor',
          spellcheck: 'false',
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            onCursorChangeRef.current?.(cursorOf(update.state));
          }
        }),
      ];
    };

    // Mount CodeMirror once and destroy on unmount.
    useEffect(() => {
      const host = hostRef.current;
      if (host === null) return;
      const state = EditorState.create({
        doc: initialValueRef.current,
        extensions: buildExtensions(),
      });
      const view = new EditorView({ state, parent: host });
      viewRef.current = view;
      activeScriptIdRef.current = scriptId;
      onCursorChangeRef.current?.(cursorOf(view.state));
      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Switch script: replace the whole EditorState so undo history stays per open script session.
    useEffect(() => {
      const view = viewRef.current;
      if (view === null) return;
      if (activeScriptIdRef.current !== scriptId) {
        activeScriptIdRef.current = scriptId;
        const nextState = EditorState.create({
          doc: value,
          extensions: buildExtensions(),
        });
        view.setState(nextState);
        onCursorChangeRef.current?.(cursorOf(nextState));
        return;
      }
      // Same script, external value update (e.g. discard draft or reload from server).
      const current = view.state.doc.toString();
      if (current !== value) {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: value },
        });
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scriptId, value]);

    // Update theme in place via Compartment so cursor, selection and undo history stay intact.
    useEffect(() => {
      const view = viewRef.current;
      if (view === null) return;
      view.dispatch({
        effects: themeCompartmentRef.current.reconfigure(pineEditorTheme(theme)),
      });
    }, [theme]);

    // When the catalog object changes (e.g. engine catalog arrives), dispatch an empty transaction
    // so `@md/pine-lang`'s `pineRoleDecorations` recolours immediately.
    useEffect(() => {
      if (catalogRef.current === catalog) return;
      catalogRef.current = catalog;
      viewRef.current?.dispatch({});
    }, [catalog]);

    useImperativeHandle(
      ref,
      () => ({
        reveal(diagnostic: Diagnostic): number {
          const view = viewRef.current;
          if (view === null) return 0;
          const doc = view.state.doc.toString();
          const offset = diagnosticOffset(doc, diagnostic);
          view.dispatch({
            selection: { anchor: offset, head: offset },
            effects: EditorView.scrollIntoView(offset, { y: 'center' }),
          });
          view.focus();
          onCursorChangeRef.current?.(cursorOf(view.state));
          return offset;
        },
        getCursor(): CursorPosition {
          const view = viewRef.current;
          return view === null ? { line: 1, column: 1, offset: 0 } : cursorOf(view.state);
        },
        getView(): EditorView | null {
          return viewRef.current;
        },
      }),
      [],
    );

    return (
      <div
        ref={hostRef}
        data-testid="pine-code-editor"
        dir="ltr"
        className="min-h-0 flex-1 overflow-hidden bg-surface"
      />
    );
  },
);
