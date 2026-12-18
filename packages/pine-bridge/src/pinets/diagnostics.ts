// The diagnostics the PineTS engine writes itself (`docs/pine-ts.md` §4.b): the version gate, the
// source-size guard, PineTS's compile errors turned into our codes and messages, the `active`
// warning of §4.c, and the library refusal of `createInstance`.
import { lex, type Token } from '@md/pine-lang/lexer';
import {
  type Diagnostic,
  type DiagnosticCategory,
  MAX_SOURCE_LENGTH,
  type SourceRange,
} from '@md/protocol/pine';

/** Where a diagnostic without a place of its own points: the start of the script. */
export const ZERO_RANGE: SourceRange = {
  start: { line: 1, column: 1, offset: 0 },
  end: { line: 1, column: 1, offset: 0 },
};

/** §4.b step 4: the codes kept from DegenView. */
export const KEPT_DIAGNOSTIC_CODES = [
  'PINE0001',
  'PINE0002',
  'PINE1001',
  'PINE1002',
  'PINE1003',
  'PINE1004',
  'PINE1005',
  'PINE3001',
  'PINE3002',
  'PINE7001',
  'PINE8001',
  'PINE8002',
  'PINE8007',
  'PINE8009',
  'PINE9001',
] as const;

/** §4.b step 4: the codes the PineTS engine adds. */
export const NEW_DIAGNOSTIC_CODES = [
  'PINE5001',
  'PINE5002',
  'PINE5003',
  'PINE5004',
  'PINE5005',
  'PINE5006',
  'PINE5007',
  'PINE5099',
  'PINE5101',
  'PINE5102',
  'PINE5103',
] as const;

/** Every code the PineTS engine reports; DegenView's PINE2xxx, PINE4xxx and most PINE7xxx are gone. */
export const DIAGNOSTIC_CODES: readonly DiagnosticCode[] = [
  ...KEPT_DIAGNOSTIC_CODES,
  ...NEW_DIAGNOSTIC_CODES,
];
export type DiagnosticCode =
  | (typeof KEPT_DIAGNOSTIC_CODES)[number]
  | (typeof NEW_DIAGNOSTIC_CODES)[number];

function error(
  code: DiagnosticCode,
  category: DiagnosticCategory,
  message: string,
  range: SourceRange,
): Diagnostic {
  return { code, severity: 'error', category, message, range };
}

/**
 * §4.b.1, the version gate PineTS must never be called without (B1): `null` when `version` is 5
 * or 6, else the diagnostic that stops the compile.
 */
export function versionDiagnostic(version: number | null): Diagnostic | null {
  if (version === null) {
    return error(
      'PINE0001',
      'semantic',
      "Add //@version=6 as the script's first line: a script without it cannot run.",
      ZERO_RANGE,
    );
  }
  if (version < 5 || version > 6) {
    return error(
      'PINE0002',
      'semantic',
      `Pine Script version ${version} is not supported: use version 5 or 6.`,
      ZERO_RANGE,
    );
  }
  return null;
}

/**
 * §4.b.2: a source longer than `MAX_SOURCE_LENGTH` UTF-16 code units gets the lexer's PINE8001.
 * The lexer counts code points, so it is asked about a source of exactly the length that fails.
 */
export function sourceSizeDiagnostic(source: string): Diagnostic | null {
  if (source.length <= MAX_SOURCE_LENGTH) return null;
  const [diagnostic] = lex(' '.repeat(MAX_SOURCE_LENGTH + 1)).diagnostics;
  return diagnostic ?? null;
}

/** §4.b "Library": what `createInstance` answers for a `library()` script. */
export const LIBRARY_DIAGNOSTIC: Diagnostic = error(
  'PINE3001',
  'semantic',
  'A library has nothing to run: add it to a script with import.',
  ZERO_RANGE,
);

/**
 * §4.c: the warning for an `active` condition that cannot be read before the script runs, or that
 * is not a bool at the defaults. DegenView's text, backticks included.
 */
export function ignoredActiveDiagnostic(callee: string, range: SourceRange): Diagnostic {
  return {
    code: 'PINE7001',
    severity: 'warning',
    category: 'unsupported',
    message: `${callee}(): \`active\` is ignored. Only inputs declared above it and constants can set it, so the input can always be edited.`,
    range,
  };
}

const TRANSPILE_PREFIX = /^Failed to transpile Pine Script version \d+: /;
const POSITION = /^(.*?) at (\d+):(\d+)((?: - .*)?)$/s;
const UNDECLARED = /^Undeclared identifier "(.+)"$/s;
const UNEXPECTED_TOKEN = /^Unexpected token \S+ '(.*)'$/s;
const LEXICAL = /^(?:Unterminated|Invalid color literal|Unexpected character)/;
const LIBRARY_PROBLEM = /import|library/i;

/** A hint or a body PineTS writes in lower case and without a full stop, as a sentence. */
function sentence(text: string): string {
  const capital = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}

function withHint(message: string, hint: string | null): string {
  return hint === null ? message : `${sentence(message)} ${sentence(hint)}`;
}

/** The point at `line`:`column` (1-based), its offset counted over `\n`-separated lines. */
function pointRange(source: string, line: number, column: number): SourceRange {
  let lineStart = 0;
  for (let current = 1; current < line; current++) {
    const newline = source.indexOf('\n', lineStart);
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  const offset = Math.min(lineStart + column - 1, source.length);
  const point = { line, column, offset };
  return { start: point, end: { ...point } };
}

/** The first identifier token `name` that does not follow a `dot`: where an undeclared name is. */
function identifierRange(source: string, name: string): SourceRange {
  const { tokens } = lex(source);
  let previous: Token | undefined;
  for (const token of tokens) {
    if (token.kind === 'identifier' && token.value === name && previous?.kind !== 'dot') {
      return token.range;
    }
    previous = token;
  }
  return ZERO_RANGE;
}

function errorName(thrown: unknown): string | null {
  if (typeof thrown !== 'object' || thrown === null || !('name' in thrown)) return null;
  return typeof thrown.name === 'string' ? thrown.name : null;
}

function errorText(thrown: unknown): string {
  if (thrown instanceof Error) return thrown.message;
  return String(thrown);
}

/**
 * §4.b, "Turning a PineTS error into a `Diagnostic`": `thrown` is what `resolveImports` or
 * `prepare` threw for `source`.
 */
export function pinetsDiagnostic(thrown: unknown, source: string): Diagnostic {
  const text = errorText(thrown).replace(TRANSPILE_PREFIX, '');
  const position = POSITION.exec(text);
  let body = text;
  let hint: string | null = null;
  let range = ZERO_RANGE;
  if (position !== null) {
    body = position[1] ?? '';
    const tail = position[4] ?? '';
    hint = tail === '' ? null : tail.slice(' - '.length);
    range = pointRange(source, Number(position[2]), Number(position[3]));
  }

  if (errorName(thrown) === 'ClosedWorldViolation') {
    const undeclared = UNDECLARED.exec(body);
    if (undeclared !== null) {
      const name = undeclared[1] ?? '';
      return error(
        'PINE5003',
        'semantic',
        `${name} is not defined.`,
        identifierRange(source, name),
      );
    }
    return error(
      'PINE5004',
      'semantic',
      `This script uses something Pine does not allow: ${body}`,
      range,
    );
  }
  if (body.startsWith('Unexpected token EOF')) {
    return error('PINE5001', 'syntax', 'The script ends before this statement is complete.', range);
  }
  if (body.startsWith('Unexpected token NEWLINE')) {
    return error('PINE5001', 'syntax', 'Unexpected line break.', range);
  }
  const unexpected = UNEXPECTED_TOKEN.exec(body);
  if (unexpected !== null) {
    return error('PINE5001', 'syntax', withHint(`Unexpected “${unexpected[1]}”.`, hint), range);
  }
  if (body.startsWith('Expected ')) {
    return error('PINE5001', 'syntax', body.replaceAll('but got', 'but found'), range);
  }
  if (body.startsWith('Indentation error') || (hint?.includes('indented by') ?? false)) {
    return error('PINE5002', 'syntax', hint === null ? body : sentence(hint), range);
  }
  if (LEXICAL.test(body)) {
    return error('PINE5001', 'lexical', body, range);
  }
  if (LIBRARY_PROBLEM.test(body)) {
    return error('PINE5005', 'semantic', body, range);
  }
  return error('PINE5099', 'semantic', withHint(body, hint), range);
}
