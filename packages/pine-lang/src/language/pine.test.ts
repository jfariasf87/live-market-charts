import {
  CompletionContext,
  type CompletionResult,
  type CompletionSource,
  pickedCompletion,
} from '@codemirror/autocomplete';
import { indentSelection, insertNewlineAndIndent } from '@codemirror/commands';
import {
  ensureSyntaxTree,
  getIndentation,
  getIndentUnit,
  IndentContext,
} from '@codemirror/language';
import { diagnosticCount, setDiagnostics } from '@codemirror/lint';
import {
  EditorState,
  type StateCommand,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { type DecorationSet, EditorView } from '@codemirror/view';
import type { BuiltinCatalog, Diagnostic } from '@md/protocol/pine';
import { describe, expect, it } from 'vitest';
import { toLintDiagnostics } from '../lint/index.ts';
import { pine } from './index.ts';

const TEST_CATALOG: BuiltinCatalog = {
  functions: ['indicator', 'plot', 'ta.ema', 'ta.sma'],
  variables: ['bar_index', 'close'],
  constants: ['color.red'],
  types: ['array', 'bool', 'color', 'float', 'int', 'string'],
  namespaces: [{ name: 'ta', members: ['ema', 'sma'] }],
};

const EMPTY_CATALOG: BuiltinCatalog = {
  functions: [],
  variables: [],
  constants: [],
  types: [],
  namespaces: [],
};

function pineState(doc: string, caret = doc.length): EditorState {
  return EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: pine({ catalog: () => TEST_CATALOG }),
  });
}

/** The state a command dispatches, as the editor would apply it. */
function run(state: EditorState, command: StateCommand): EditorState {
  let next = state;
  command({
    state,
    dispatch: (tr) => {
      next = tr.state;
    },
  });
  return next;
}

/** Types `text` at the caret the way the editor does, so `indentOnInput` sees it. */
function type(state: EditorState, text: string): EditorState {
  const at = state.selection.main.head;
  return state.update({
    changes: { from: at, insert: text },
    selection: { anchor: at + text.length },
    userEvent: 'input.type',
  }).state;
}

function collectDecorations(state: EditorState): { from: number; to: number; cls: string }[] {
  const facetValues = state.facet(EditorView.decorations);
  const found: { from: number; to: number; cls: string }[] = [];
  for (const value of facetValues) {
    if (typeof value === 'function') continue;
    const set: DecorationSet = value;
    const cursor = set.iter();
    while (cursor.value !== null) {
      const cls = typeof cursor.value.spec?.class === 'string' ? cursor.value.spec.class : '';
      if (cls.startsWith('cm-pine-')) {
        found.push({ from: cursor.from, to: cursor.to, cls });
      }
      cursor.next();
    }
  }
  return found;
}

describe('pine() CodeMirror 6 extensions (EditorState in Node)', () => {
  it('installs StreamLanguage with comment toggling, bracket closing, and indentOnInput data', () => {
    const doc = '//@version=6\nindicator("Demo")\nx = ta.sma(close, 14)\n';
    const state = EditorState.create({
      doc,
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });

    const tree = ensureSyntaxTree(state, doc.length, 1000);
    expect(tree).not.toBeNull();
    expect(tree?.length).toBe(doc.length);

    expect(state.languageDataAt('commentTokens', 0)).toEqual([{ line: '//' }]);
    expect(state.languageDataAt('closeBrackets', 0)).toEqual([{ brackets: ['(', '[', '"', "'"] }]);
    const indentPatterns = state.languageDataAt<RegExp>('indentOnInput', 0);
    expect(indentPatterns).toHaveLength(1);
    expect(indentPatterns[0]?.test('    else')).toBe(true);
    expect(indentPatterns[0]?.test('    )')).toBe(true);
    expect(indentPatterns[0]?.test('    ]')).toBe(true);
    expect(indentPatterns[0]?.test('    x = 1')).toBe(false);
  });

  it('attaches cm-pine-<role> mark decorations and recomputes them when the document changes', () => {
    const initial = '//@version=6\nlen = 14\nx = ta.sma(close, len)\n';
    const state = EditorState.create({
      doc: initial,
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });

    const marks = collectDecorations(state).map((m) => [initial.slice(m.from, m.to), m.cls]);
    expect(marks).toContainEqual(['//@version=6', 'cm-pine-directive']);
    expect(marks).toContainEqual(['len', 'cm-pine-user_variable']);
    expect(marks).toContainEqual(['14', 'cm-pine-number']);
    expect(marks).toContainEqual(['ta', 'cm-pine-namespace']);
    expect(marks).toContainEqual(['sma', 'cm-pine-builtin_function']);
    expect(marks).toContainEqual(['close', 'cm-pine-builtin_variable']);

    // Selection-only transaction keeps the existing DecorationSet instance.
    const beforeSet = state.facet(EditorView.decorations)[0];
    const moved = state.update({ selection: { anchor: 5 } }).state;
    expect(moved.facet(EditorView.decorations)[0]).toBe(beforeSet);

    // Document edit recomputes decorations with the new content.
    const edited = state.update({
      changes: { from: initial.length, insert: 'plot(x, color=color.red)\n' },
    }).state;
    const editedDoc = edited.doc.toString();
    const editedMarks = collectDecorations(edited).map((m) => [
      editedDoc.slice(m.from, m.to),
      m.cls,
    ]);
    expect(editedMarks).toContainEqual(['plot', 'cm-pine-builtin_function']);
    expect(editedMarks).toContainEqual(['red', 'cm-pine-builtin_constant']);
  });

  it('provides 4-space indentation via indentService, including simulated line breaks', () => {
    const state = EditorState.create({
      doc: 'if close > 0\n    x = 1\nelse\n',
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });
    expect(getIndentUnit(state)).toBe(4);
    expect(getIndentation(state, state.doc.line(2).from)).toBe(4);
    expect(getIndentation(state, state.doc.line(3).from)).toBe(0);
    expect(getIndentation(state, state.doc.line(4).from)).toBe(4);

    // Simulated Enter right after `f(x) =>` computes indent 4 for the upcoming new line.
    const fnState = EditorState.create({
      doc: 'f(x) =>',
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });
    const ctx = new IndentContext(fnState, { simulateBreak: 7 });
    expect(getIndentation(ctx, 7)).toBe(4);
  });

  it('keeps Return inside a block when pressed twice', () => {
    const once = run(pineState('if a\n    x = 1'), insertNewlineAndIndent);
    expect(once.doc.toString()).toBe('if a\n    x = 1\n    ');
    const twice = run(once, insertNewlineAndIndent);
    expect(twice.doc.toString()).toBe('if a\n    x = 1\n\n    ');
  });

  it('reindenting never moves a statement into or out of a block', () => {
    const doc = 'if a\n    x = 1\ny = 2\nplot(close,\n    1\n        )';
    const all = EditorState.create({
      doc,
      selection: { anchor: 0, head: doc.length },
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });
    // `y = 2` stays outside the `if`; the closing bracket lines up with its opener's line.
    expect(run(all, indentSelection).doc.toString()).toBe(
      'if a\n    x = 1\ny = 2\nplot(close,\n    1\n)',
    );
  });

  it('typing else keeps it with the if its indentation names', () => {
    const outer = type(pineState('if a\n    if b\n        y = 1\nels'), 'e');
    expect(outer.doc.toString()).toBe('if a\n    if b\n        y = 1\nelse');
    const inner = type(pineState('if a\n    if b\n        y = 1\n        els'), 'e');
    expect(inner.doc.toString()).toBe('if a\n    if b\n        y = 1\n    else');
  });

  it('recolours once a catalog that arrived late is in', () => {
    let catalog = EMPTY_CATALOG;
    const doc = 'plot(close)\n';
    const state = EditorState.create({ doc, extensions: pine({ catalog: () => catalog }) });
    const roleOf = (s: EditorState, text: string) =>
      collectDecorations(s).find((m) => doc.slice(m.from, m.to) === text)?.cls;
    expect(roleOf(state, 'close')).toBeUndefined();
    catalog = TEST_CATALOG;
    // Any transaction will do: the editor dispatches an empty one when the catalog changes.
    const refreshed = state.update({}).state;
    expect(roleOf(refreshed, 'close')).toBe('cm-pine-builtin_variable');
    expect(roleOf(refreshed, 'plot')).toBe('cm-pine-builtin_function');
  });

  it('wires completeAt into the autocomplete language data source', async () => {
    const doc = 'myVar = 1\nx = ta.sm';
    const state = EditorState.create({
      doc,
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });
    const sources = state.languageDataAt<CompletionSource>('autocomplete', doc.length);
    expect(sources).toHaveLength(1);
    const source = sources[0];
    expect(source).toBeDefined();
    if (source === undefined) return;

    const result: CompletionResult | null = await source(
      new CompletionContext(state, doc.length, false),
    );
    expect(result?.from).toBe(doc.indexOf('ta.sm'));
    expect(result?.to).toBe(doc.length);
    expect(result?.options.map((o) => o.label)).toEqual(['ta.sma']);
    expect(typeof result?.options[0]?.apply).toBe('function');

    // Quiet inside comments.
    const commentState = EditorState.create({
      doc: '// ta.sm',
      extensions: pine({ catalog: () => TEST_CATALOG }),
    });
    const commentSources = commentState.languageDataAt<CompletionSource>('autocomplete', 8);
    const inComment = await commentSources[0]?.(new CompletionContext(commentState, 8, true));
    expect(inComment).toBeNull();
  });

  it('accepting a function writes its call, unless one already follows', async () => {
    const accept = async (doc: string, caret: number) => {
      let state = pineState(doc, caret);
      const source = state.languageDataAt<CompletionSource>('autocomplete', caret)[0];
      const result = await source?.(new CompletionContext(state, caret, false));
      const option = result?.options[0];
      if (result == null || option === undefined || typeof option.apply !== 'function') {
        throw new Error(`no function offered in ${doc}`);
      }
      const dispatched: Transaction[] = [];
      // `apply` reads and dispatches through the view; a state stands in for it here.
      const view = {
        get state() {
          return state;
        },
        dispatch(spec: TransactionSpec) {
          const tr = state.update(spec);
          dispatched.push(tr);
          state = tr.state;
        },
      };
      option.apply(view as unknown as EditorView, option, result.from, result.to ?? caret);
      return { state, tr: dispatched[0], option };
    };

    const call = await accept('x = ta.sm', 9);
    expect(call.state.doc.toString()).toBe('x = ta.sma()');
    expect(call.state.selection.main.head).toBe('x = ta.sma('.length);
    expect(call.tr?.isUserEvent('input.complete')).toBe(true);
    expect(call.tr?.annotation(pickedCompletion)).toBe(call.option);

    const named = await accept('x = ta.sm(close)', 9);
    expect(named.state.doc.toString()).toBe('x = ta.sma(close)');
    expect(named.state.selection.main.head).toBe('x = ta.sma'.length);
    expect(named.tr?.isUserEvent('input.complete')).toBe(true);
  });

  it('mounts the optional linter extension and accepts mapped diagnostics on EditorState', () => {
    const doc = 'plot(missing)\n';
    const protocolDiagnostics: Diagnostic[] = [
      {
        code: 'PINE3050',
        severity: 'error',
        category: 'semantic',
        message: "Unknown identifier 'missing'.",
        range: {
          start: { line: 1, column: 6, offset: 5 },
          end: { line: 1, column: 13, offset: 12 },
        },
      },
    ];
    const state = EditorState.create({
      doc,
      extensions: pine({
        catalog: () => TEST_CATALOG,
        diagnose: async () => protocolDiagnostics,
      }),
    });

    const withDiags = state.update(
      setDiagnostics(state, toLintDiagnostics(doc, protocolDiagnostics)),
    ).state;
    expect(diagnosticCount(withDiags)).toBe(1);
  });
});
