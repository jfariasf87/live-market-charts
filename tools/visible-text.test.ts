import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Exception,
  findViolations,
  hasLetters,
  isExemptText,
  loadWebTsxFiles,
  scanTsx,
} from './visible-text.ts';

const repoRoot = resolve(import.meta.dirname, '..');

describe('visible-text', () => {
  it('the web tree has no hardcoded visible text', () => {
    const violations = findViolations(loadWebTsxFiles(repoRoot));
    const formatted = violations.map(
      (v) => `${v.path}:${v.line} [${v.kind}${v.attr ? `:${v.attr}` : ''}] ${v.text}`,
    );
    expect(formatted).toEqual([]);
  });

  it('reads every web app, and none of their tests', () => {
    const paths = loadWebTsxFiles(repoRoot).map((file) => file.path);
    expect(paths.some((path) => path.startsWith('apps/web/src/'))).toBe(true);
    expect(paths.some((path) => /\.test\.tsx$|\/testing\.tsx$/.test(path))).toBe(false);
    const planted = {
      path: 'apps/web/src/rooms/Planted.tsx',
      text: 'export const Planted = () => <p title="Watching live">Room ended</p>;',
    };
    expect(findViolations([planted]).map((v) => [v.kind, v.text])).toEqual([
      ['visible_attr', 'Watching live'],
      ['jsx_text', 'Room ended'],
    ]);
  });

  it('flags JSX text containing letters with its file and line number', () => {
    const source = [
      'export function Demo() {',
      '  return (',
      '    <div>',
      '      <button>Save</button>',
      '      <p>No data yet</p>',
      '    </div>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Demo.tsx', source)).toEqual([
      { kind: 'jsx_text', path: 'apps/web/src/Demo.tsx', line: 4, text: 'Save' },
      { kind: 'jsx_text', path: 'apps/web/src/Demo.tsx', line: 5, text: 'No data yet' },
    ]);
  });

  it('flags string and template literals in every visible attribute', () => {
    const source = [
      'export function Form({ name }: { name: string }) {',
      '  return (',
      '    <input',
      '      aria-label="Close dialog"',
      '      aria-description={`Details for ${name}`}',
      '      title={"Open menu"}',
      '      placeholder="Enter symbol"',
      '      alt="Market icon"',
      '      label="Password"',
      '      hint={`At least ${8} characters`}',
      '      className="flex gap-2"',
      '      data-testid="search-input"',
      '    />',
      '  );',
      '}',
    ].join('\n');
    const findings = scanTsx('apps/web/src/Form.tsx', source);
    expect(findings.map((f) => [f.line, f.attr, f.kind])).toEqual([
      [4, 'aria-label', 'visible_attr'],
      [5, 'aria-description', 'visible_attr'],
      [6, 'title', 'visible_attr'],
      [7, 'placeholder', 'visible_attr'],
      [8, 'alt', 'visible_attr'],
      [9, 'label', 'visible_attr'],
      [10, 'hint', 'visible_attr'],
    ]);
  });

  it('flags conditional string literals in visible attributes but ignores comparison operands', () => {
    const source = [
      'export function Toggle({ open, state, m }: any) {',
      "  const ok = state === 'open';",
      '  return (',
      "    <button title={open ? 'Hide' : 'Show'} aria-label={state === 'open' ? m.open : m.closed}>",
      "      {state === 'loading' ? m.loading : m.ready}",
      '    </button>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Toggle.tsx', source)).toEqual([
      {
        kind: 'visible_attr',
        path: 'apps/web/src/Toggle.tsx',
        line: 4,
        attr: 'title',
        text: 'Hide',
      },
      {
        kind: 'visible_attr',
        path: 'apps/web/src/Toggle.tsx',
        line: 4,
        attr: 'title',
        text: 'Show',
      },
    ]);
  });

  it('flags string and template literals as JSX children', () => {
    const source = [
      'export function Status({ name, busy, fallback }: any) {',
      '  return (',
      '    <div>',
      "      {'Loading…'}",
      '      {`Hello ${name}`}',
      "      {busy && 'Working'}",
      "      {fallback ?? 'Unknown'}",
      '    </div>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Status.tsx', source).map((f) => [f.line, f.kind, f.text])).toEqual(
      [
        [4, 'jsx_child_string', 'Loading…'],
        [5, 'jsx_child_string', '`Hello ${name}`'],
        [6, 'jsx_child_string', 'Working'],
        [7, 'jsx_child_string', 'Unknown'],
      ],
    );
  });

  it('allows punctuation, symbols, HTML symbol entities, URLs, and catalog references', () => {
    const source = [
      'export function Clean({ m, note, price }: any) {',
      '  return (',
      '    <section aria-label={m.title} className="p-2" data-testid="card">',
      '      <span>·</span>',
      '      <span>—</span>',
      '      <span>%</span>',
      '      <span>&mdash; &times;</span>',
      "      {note === null ? '' : ` · ${note}`}",
      '      <a title="https://example.com/docs" href="https://example.com">{price}</a>',
      '      {/* Comment with English words */}',
      '    </section>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Clean.tsx', source)).toEqual([]);
  });

  it('handles TypeScript generics, JSX generic components, regexes, and comparisons', () => {
    const source = [
      'type Fn = <T>(x: T) => T;',
      'const arrow = <T,>(x: T) => x;',
      'const bounded = <T extends object>(x: T) => x;',
      'const pattern = /<div title="No">No<\\/div>/g;',
      'export function Complex({ a, b, m }: any) {',
      '  const flag = a < b && b > 0;',
      '  return (',
      '    <Segmented<string | number> label={m.label} title="Planted">',
      '      {flag ? <span /> : null}',
      '    </Segmented>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Complex.tsx', source)).toEqual([
      {
        kind: 'visible_attr',
        path: 'apps/web/src/Complex.tsx',
        line: 8,
        attr: 'title',
        text: 'Planted',
      },
    ]);
  });

  it('handles fragments and nested JSX inside attribute expressions', () => {
    const source = [
      'export function Nested({ m }: any) {',
      '  return (',
      '    <>',
      '      <Banner action={<Button>Retry now</Button>}>{m.body}</Banner>',
      '    </>',
      '  );',
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Nested.tsx', source)).toEqual([
      { kind: 'jsx_text', path: 'apps/web/src/Nested.tsx', line: 4, text: 'Retry now' },
    ]);
  });

  it('applies documented exceptions and flags stale exceptions', () => {
    const files = [
      { path: 'apps/web/src/A.tsx', text: 'export const A = () => <span>Keep</span>;' },
      { path: 'apps/web/src/B.tsx', text: 'export const B = () => <span>Also</span>;' },
    ];
    const exceptions: Exception[] = [
      { path: 'apps/web/src/A.tsx', text: 'Keep', reason: 'test exception' },
      { path: 'apps/web/src/B.tsx', reason: 'whole file exception' },
      { path: 'apps/web/src/C.tsx', text: 'Gone', reason: 'unused exception' },
    ];
    expect(findViolations(files, exceptions)).toEqual([
      { kind: 'stale_exception', path: 'apps/web/src/C.tsx', line: 0, text: 'Gone' },
    ]);
  });

  it('distinguishes letters from punctuation and technical values', () => {
    expect(hasLetters('Save')).toBe(true);
    expect(hasLetters('Español')).toBe(true);
    expect(hasLetters('ñ')).toBe(true);
    expect(hasLetters('· — % + 123')).toBe(false);
    expect(hasLetters('&mdash; &times;')).toBe(false);
    expect(isExemptText('https://example.com')).toBe(true);
    expect(isExemptText('--accent-color')).toBe(true);
    expect(isExemptText('Save')).toBe(false);
  });

  it('decodes unicode and hex escapes before checking for letters', () => {
    const source = [
      'export function Escapes() {',
      "  return <div>{'\\u2014'}{'\\u2192'}{'\\x2d'}{'\\u0041'}{'\\u{42}'}</div>;",
      '}',
    ].join('\n');
    expect(scanTsx('apps/web/src/Escapes.tsx', source)).toEqual([
      { kind: 'jsx_child_string', path: 'apps/web/src/Escapes.tsx', line: 2, text: 'A' },
      { kind: 'jsx_child_string', path: 'apps/web/src/Escapes.tsx', line: 2, text: 'B' },
    ]);
  });
});
