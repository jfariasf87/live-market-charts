import {
  autocompletion,
  type Completion as CmCompletion,
  type CompletionSource,
  closeBrackets,
  insertCompletionText,
  pickedCompletion,
} from '@codemirror/autocomplete';
import {
  indentOnInput,
  indentService,
  indentUnit,
  StreamLanguage,
  type StreamParser,
} from '@codemirror/language';
import { linter } from '@codemirror/lint';
import { type Extension, RangeSetBuilder, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { BuiltinCatalog, Diagnostic } from '@md/protocol/pine';
import { type CompletionItem, type CompletionKind, completeAt } from '../complete/index.ts';
import { INDENT_UNIT, indentFor } from '../indent/index.ts';
import { TYPE_KEYWORDS } from '../lexer/index.ts';
import { toLintDiagnostics } from '../lint/index.ts';
import { classify, SYNTAX_ROLES, type SyntaxRole } from '../roles/index.ts';

const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'switch',
  'break',
  'continue',
  'once',
  'in',
  'to',
]);

const KEYWORDS = new Set([
  'var',
  'varip',
  'and',
  'or',
  'not',
  'import',
  'export',
  'method',
  'type',
  'enum',
  'as',
]);

const TYPE_NAMES: ReadonlySet<string> = new Set(TYPE_KEYWORDS);
const LITERALS = new Set(['true', 'false', 'na']);

const pineStreamParser: StreamParser<Record<string, never>> = {
  name: 'pine',
  startState: () => ({}),
  token(stream) {
    if (stream.eatSpace()) return null;

    if (stream.match('//')) {
      const isDirective = stream.match(/^@[A-Za-z_]+(?:=\d+)?/) !== null;
      stream.skipToEnd();
      return isDirective ? 'meta' : 'comment';
    }

    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      const quote = stream.next();
      while (!stream.eol()) {
        const next = stream.next();
        if (next === '\\') {
          stream.next();
        } else if (next === quote) {
          break;
        }
      }
      return 'string';
    }

    if (ch === '#') {
      if (stream.match(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?/)) {
        return 'color';
      }
      stream.next();
      return null;
    }

    if (stream.match(/^(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/)) {
      return 'number';
    }

    if (stream.match(/^(?::=|\+=|-=|\*=|\/=|%=|==|!=|<=|>=|\*\*|=>)/)) {
      return 'operator';
    }

    if (stream.match(/^[+\-*/%=<>?:]/)) {
      return 'operator';
    }

    if (stream.match(/^[()[\],.]/)) {
      return 'punctuation';
    }

    if (stream.match(/^[\p{Alphabetic}_][\p{Alphabetic}\p{Number}_]*/u)) {
      const word = stream.current();
      if (LITERALS.has(word)) return 'atom';
      if (CONTROL_KEYWORDS.has(word)) return 'controlKeyword';
      if (KEYWORDS.has(word)) return 'keyword';
      if (TYPE_NAMES.has(word)) return 'typeName';
      return 'variableName';
    }

    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { line: '//' },
    closeBrackets: { brackets: ['(', '[', '"', "'"] },
    indentOnInput: /^\s*(?:else\b|[)\]])$/,
  },
};

/** A line whose place the language fixes: an `else`, or one that starts with a closing bracket. */
const FIXED_PLACE_LINE = /^\s*(?:else\b|[)\]])/;

/** CodeMirror `StreamLanguage` for basic Pine tokens and language data. */
export const pineLanguage = StreamLanguage.define(pineStreamParser);

const ROLE_MARKS: Readonly<Record<SyntaxRole, Decoration>> = Object.fromEntries(
  SYNTAX_ROLES.map((role) => [role, Decoration.mark({ class: `cm-pine-${role}` })]),
) as Readonly<Record<SyntaxRole, Decoration>>;

function buildRoleDecorations(source: string, catalog: BuiltinCatalog): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const span of classify(source, catalog)) {
    const mark = ROLE_MARKS[span.role];
    builder.add(span.from, span.to, mark);
  }
  return builder.finish();
}

interface RoleDecorations {
  /** The catalog the decorations were classified with. */
  readonly catalog: BuiltinCatalog;
  readonly decorations: DecorationSet;
}

/**
 * StateField extension that attaches `cm-pine-<role>` mark decorations and recomputes them
 * whenever the document or the catalog changes. `catalog` is read on every transaction: it should
 * return the same object until the catalog changes, and the editor should then dispatch a
 * transaction (an empty one will do), so a catalog that arrives after the editor opens (the engine
 * still loading) colours the text without waiting for an edit.
 */
export function pineRoleDecorations(catalog: () => BuiltinCatalog): Extension {
  return StateField.define<RoleDecorations>({
    create(state) {
      const current = catalog();
      return { catalog: current, decorations: buildRoleDecorations(state.doc.toString(), current) };
    },
    update(value, tr) {
      const current = catalog();
      if (!tr.docChanged && current === value.catalog) return value;
      return {
        catalog: current,
        decorations: buildRoleDecorations(tr.state.doc.toString(), current),
      };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
}

/**
 * Indentation service extension backed by `indentFor` with 4-space indent units. A new line
 * (Return) gets `indentFor`'s answer. Reindenting an existing line (typing `else` or a closing
 * bracket, or `indentSelection`) moves only lines whose place the language fixes, and blank ones:
 * any other line's indentation is what puts it inside or outside a block, so moving it would change
 * what the script does.
 */
export function pineIndentService(): Extension {
  return [
    indentUnit.of(INDENT_UNIT),
    indentService.of((context, pos) => {
      const doc = context.state.doc;
      const brk = context.simulatedBreak;
      if (brk !== null && pos === brk) {
        const after = context.lineAt(pos, 1).text;
        const effectiveSource = `${doc.sliceString(0, brk)}\n${after}`;
        const targetLine = doc.lineAt(brk).number + 1;
        return indentFor(effectiveSource, targetLine);
      }
      const line = doc.lineAt(pos);
      if (/\S/.test(line.text) && !FIXED_PLACE_LINE.test(line.text)) {
        return context.lineIndent(line.from);
      }
      return indentFor(doc.toString(), line.number);
    }),
    indentOnInput(),
  ];
}

const CM_TYPE_MAP: Readonly<Record<CompletionKind, string>> = {
  user: 'variable',
  field: 'property',
  method: 'method',
  variable: 'variable',
  function: 'function',
  namespace: 'namespace',
  keyword: 'keyword',
  type: 'type',
  constant: 'constant',
};

function toCmCompletion(item: CompletionItem): CmCompletion {
  const completion: CmCompletion = {
    label: item.label,
    type: CM_TYPE_MAP[item.kind],
    detail: item.detail,
  };
  if (item.callable) {
    completion.apply = (view, picked, from, to) => {
      const nextChar = view.state.doc.sliceString(to, to + 1);
      if (nextChar === '(') {
        view.dispatch({
          ...insertCompletionText(view.state, picked.label, from, to),
          annotations: pickedCompletion.of(picked),
        });
        return;
      }
      // What `insertCompletionText` would say, so the completion closes and history and other
      // extensions see an accepted completion.
      view.dispatch({
        changes: { from, to, insert: `${picked.label}()` },
        selection: { anchor: from + picked.label.length + 1 },
        scrollIntoView: true,
        userEvent: 'input.complete',
        annotations: pickedCompletion.of(picked),
      });
    };
  }
  return completion;
}

/** CodeMirror completion source backed by `completeAt`. */
export function pineCompletionSource(catalog: () => BuiltinCatalog): CompletionSource {
  return (context) => {
    const source = context.state.doc.toString();
    const result = completeAt(source, context.pos, context.explicit, catalog());
    if (result === null) return null;
    return {
      from: result.from,
      to: result.to,
      filter: false,
      options: result.items.map(toCmCompletion),
    };
  };
}

export interface PineLanguageOptions {
  readonly catalog: () => BuiltinCatalog;
  readonly diagnose?: (source: string) => Promise<Diagnostic[]>;
}

const LINT_DELAY_MS = 300;

/**
 * Pine Script language support for CodeMirror 6: basic token stream, role decorations,
 * indentation, bracket closing, completion and an optional 300 ms debounced linter.
 */
export function pine(options: PineLanguageOptions): Extension[] {
  const completionSource = pineCompletionSource(options.catalog);
  const extensions: Extension[] = [
    pineLanguage,
    pineLanguage.data.of({ autocomplete: completionSource }),
    pineRoleDecorations(options.catalog),
    pineIndentService(),
    closeBrackets(),
    autocompletion(),
  ];

  if (options.diagnose !== undefined) {
    const diagnose = options.diagnose;
    extensions.push(
      linter(
        async (view) => {
          const source = view.state.doc.toString();
          const diagnostics = await diagnose(source);
          return toLintDiagnostics(source, diagnostics);
        },
        { delay: LINT_DELAY_MS },
      ),
    );
  }

  return extensions;
}
