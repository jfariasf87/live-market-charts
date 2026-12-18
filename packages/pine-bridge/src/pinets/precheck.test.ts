import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fc } from '@md/testkit/arbitrary';
import { describe, expect, it } from 'vitest';
import {
  checkNesting,
  MAX_BRACKET_DEPTH,
  MAX_STATEMENT_OPERATORS,
  NESTING_DIAGNOSTIC_CODE,
} from './precheck.ts';

const BUNDLED_DIR = resolve(import.meta.dirname, '../../../indicators/pine');
const FIXTURE_SCRIPTS_DIR = resolve(
  import.meta.dirname,
  '../../../protocol/test/fixtures/pine/scripts',
);

const BINARY_OPERATORS = [
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '==',
  '!=',
  '<',
  '<=',
  '>',
  '>=',
  'and',
  'or',
] as const;

describe('nesting pre-check', () => {
  it('accepts bracket depth 256 and refuses 257', () => {
    const okSource = `//@version=6\nindicator("ok")\nx = ${'('.repeat(256)}close${')'.repeat(256)}`;
    const ok = checkNesting(okSource);
    expect(ok).toEqual({ ok: true, maxBracketDepth: 256, maxStatementOperators: 0 });

    const tooDeep = `//@version=6\nindicator("deep")\nx = ${'('.repeat(257)}close${')'.repeat(257)}`;
    const refused = checkNesting(tooDeep);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.kind).toBe('bracket_depth');
      expect(refused.limit).toBe(MAX_BRACKET_DEPTH);
      expect(refused.actual).toBe(257);
      expect(refused.diagnostic.code).toBe(NESTING_DIAGNOSTIC_CODE);
      expect(refused.diagnostic.severity).toBe('error');
      expect(refused.diagnostic.category).toBe('resource');
      expect(refused.diagnostic.range.start.line).toBe(3);
    }

    // Square brackets count towards the same depth limit.
    const okBrackets = `x = ${'a['.repeat(256)}0${']'.repeat(256)}`;
    expect(checkNesting(okBrackets).ok).toBe(true);
    const tooDeepBrackets = `x = ${'a['.repeat(257)}0${']'.repeat(257)}`;
    const refusedBrackets = checkNesting(tooDeepBrackets);
    expect(refusedBrackets.ok).toBe(false);
    if (!refusedBrackets.ok) expect(refusedBrackets.kind).toBe('bracket_depth');
  });

  it('counts unary signs and not with the other operators', () => {
    const unary = checkNesting(`x = ${'-'.repeat(512)}close`);
    expect(unary).toEqual({ ok: true, maxBracketDepth: 0, maxStatementOperators: 512 });
    const chain = checkNesting(`plot(${'-'.repeat(6000)}close)`);
    expect(chain.ok).toBe(false);
    if (!chain.ok) {
      expect(chain.kind).toBe('statement_operators');
      expect(chain.actual).toBe(513);
      expect(chain.diagnostic.message).toBe(
        'This statement has more than 512 operators. Split it into smaller ones.',
      );
    }
    expect(checkNesting(`x = ${'not '.repeat(513)}true`).ok).toBe(false);
    expect(checkNesting('x = -1 + -close').ok && checkNesting('x = -1 + -close')).toEqual({
      ok: true,
      maxBracketDepth: 0,
      maxStatementOperators: 3,
    });
  });

  it('accepts 512 binary or ternary operators in one statement and refuses 513', () => {
    const okBinary = `x = close${' + close'.repeat(512)}`;
    const ok = checkNesting(okBinary);
    expect(ok).toEqual({ ok: true, maxBracketDepth: 0, maxStatementOperators: 512 });

    const tooManyBinary = `x = close${' + close'.repeat(513)}`;
    const refused = checkNesting(tooManyBinary);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.kind).toBe('statement_operators');
      expect(refused.limit).toBe(MAX_STATEMENT_OPERATORS);
      expect(refused.actual).toBe(513);
      expect(refused.diagnostic.code).toBe(NESTING_DIAGNOSTIC_CODE);
      expect(refused.diagnostic.category).toBe('resource');
    }

    const okTernary = `x = ${'c ? 1 : '.repeat(512)}0`;
    expect(checkNesting(okTernary)).toEqual({
      ok: true,
      maxBracketDepth: 0,
      maxStatementOperators: 512,
    });

    const tooManyTernary = `x = ${'c ? 1 : '.repeat(513)}0`;
    const refusedTernary = checkNesting(tooManyTernary);
    expect(refusedTernary.ok).toBe(false);
    if (!refusedTernary.ok) expect(refusedTernary.kind).toBe('statement_operators');
  });

  it('ignores brackets and operators inside strings and comments', () => {
    const source = [
      '//@version=6',
      `// ${'('.repeat(1000)} ${'a + '.repeat(1000)}`,
      `s1 = "${'('.repeat(600)} ${'a + '.repeat(600)} \\"${'['.repeat(400)}\\""`,
      `s2 = '${'['.repeat(600)} ${'a ? b : '.repeat(600)} \\'${'('.repeat(400)}\\''`,
      'x = -1e-5 + +2e+3',
      'plot(x)',
    ].join('\n');
    const result = checkNesting(source);
    // `x = -1e-5 + +2e+3`: the two signs and the `+` count; an exponent's sign does not.
    expect(result).toEqual({ ok: true, maxBracketDepth: 1, maxStatementOperators: 3 });
  });

  it('resets operator counts across separate statements but carries across continuations', () => {
    const twoStatements = [
      `a = close${' + close'.repeat(400)}`,
      `b = close${' + close'.repeat(400)}`,
    ].join('\n');
    expect(checkNesting(twoStatements)).toEqual({
      ok: true,
      maxBracketDepth: 0,
      maxStatementOperators: 400,
    });

    // Trailing `+` continues the statement onto the next line.
    const continued = [
      `a = close${' + close'.repeat(300)} +`,
      `    close${' + close'.repeat(300)}`,
    ].join('\n');
    const refused = checkNesting(continued);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.kind).toBe('statement_operators');

    // Wrapped line (indent not a multiple of 4) continues the statement.
    const wrapped = [
      `a = close${' + close'.repeat(300)}`,
      `  + close${' + close'.repeat(300)}`,
    ].join('\n');
    const refusedWrapped = checkNesting(wrapped);
    expect(refusedWrapped.ok).toBe(false);
    if (!refusedWrapped.ok) expect(refusedWrapped.kind).toBe('statement_operators');
  });

  it('accepts every bundled indicator and all 13 fixture scripts', () => {
    for (const dir of [BUNDLED_DIR, FIXTURE_SCRIPTS_DIR]) {
      const files = readdirSync(dir).filter((f) => f.endsWith('.pine'));
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const source = readFileSync(resolve(dir, file), 'utf8');
        const result = checkNesting(source);
        expect(result.ok, file).toBe(true);
      }
    }
  });

  it('property: accepts bracket depth <= 256 and refuses > 256 with decoy strings and comments', () => {
    const depthArb = fc.oneof(
      fc.integer({ min: MAX_BRACKET_DEPTH - 4, max: MAX_BRACKET_DEPTH + 4 }),
      fc.integer({ min: 0, max: 320 }),
    );
    const bracketArb = depthArb.chain((depth) =>
      fc.array(fc.constantFrom<'(' | '['>('(', '['), { minLength: depth, maxLength: depth }),
    );
    const decoyArb = fc.constantFrom(
      '',
      ` // ${'('.repeat(300)}\n`,
      `s = "${'(['.repeat(200)}"\n`,
      `t = '${'[['.repeat(200)}'\n`,
    );

    fc.assert(
      fc.property(bracketArb, decoyArb, (brackets, decoy) => {
        const open = brackets.map((b) => (b === '[' ? 'a[' : '(')).join('');
        const close = [...brackets]
          .reverse()
          .map((b) => (b === '[' ? ']' : ')'))
          .join('');
        const source = `${decoy}x = ${open}close${close}`;
        const result = checkNesting(source);
        if (brackets.length <= MAX_BRACKET_DEPTH) {
          expect(result.ok).toBe(true);
          if (result.ok) {
            expect(result.maxBracketDepth).toBe(brackets.length);
          }
        } else {
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.kind).toBe('bracket_depth');
            expect(result.actual).toBe(MAX_BRACKET_DEPTH + 1);
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('property: accepts <= 512 operators per statement and refuses > 512 across binary and ternary ops', () => {
    const opArb = fc.constantFrom(...BINARY_OPERATORS, '?');
    const countArb = fc.oneof(
      fc.integer({ min: MAX_STATEMENT_OPERATORS - 4, max: MAX_STATEMENT_OPERATORS + 4 }),
      fc.integer({ min: 0, max: 600 }),
    );
    const stmtArb = countArb.chain((count) =>
      fc.array(opArb, { minLength: count, maxLength: count }),
    );

    fc.assert(
      fc.property(
        fc.array(stmtArb, { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        (statements, withDecoys) => {
          const lines: string[] = [];
          if (withDecoys) {
            lines.push(`// ${'a + '.repeat(600)}b`);
            lines.push(`labelText = "${'x + '.repeat(600)}y"`);
          }
          for (let s = 0; s < statements.length; s += 1) {
            const ops = statements[s] ?? [];
            let expr = 'v';
            for (const op of ops) {
              if (op === '?') {
                expr += ' ? v : v';
              } else {
                expr += ` ${op} v`;
              }
            }
            lines.push(`r${s} = ${expr}`);
          }
          const maxCount = Math.max(...statements.map((ops) => ops.length));
          const result = checkNesting(lines.join('\n'));

          if (maxCount <= MAX_STATEMENT_OPERATORS) {
            expect(result.ok).toBe(true);
            if (result.ok) {
              expect(result.maxStatementOperators).toBe(maxCount);
            }
          } else {
            expect(result.ok).toBe(false);
            if (!result.ok) {
              expect(result.kind).toBe('statement_operators');
              expect(result.actual).toBe(MAX_STATEMENT_OPERATORS + 1);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});
