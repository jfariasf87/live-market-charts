// Ported from DegenView src/pine_studio/library/demo.rs (GPL-3.0-only).
// The 9 bundled example Pine scripts (their sources are in `@md/indicators/demos`), seeded once
// into the script library on first run, plus a lightweight declaration scanner used when no Pine
// compiler is injected.
import type { ScriptType } from '@md/protocol/pine';

export { DEMO_SCRIPTS, type DemoScript } from '@md/indicators/demos';

function isIdentStart(code: number): boolean {
  return (
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) || // a-z
    code === 95 // _
  );
}

function isIdentPart(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDeclarationKeyword(word: string): word is ScriptType {
  return word === 'indicator' || word === 'strategy' || word === 'library';
}

/**
 * Scans Pine source outside comments and string literals for a unique top-level `indicator()`,
 * `strategy()`, or `library()` declaration. Returns `undefined` when none or more than one is
 * found (matching DegenView's `PINE3001` missing/duplicated declaration behaviour).
 */
export function detectDeclaredScriptType(source: string): ScriptType | undefined {
  const found: ScriptType[] = [];
  let prevSignificant = '';
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch === undefined) break;

    // Single-line comment (`// ...`).
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    // String literal (`"..."` or `'...'`).
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        const cur = source[i];
        if (cur === '\\') {
          i += 2;
          continue;
        }
        i += 1;
        if (cur === quote) break;
      }
      prevSignificant = quote;
      continue;
    }

    // Whitespace.
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    const code = ch.charCodeAt(0);
    if (isIdentStart(code)) {
      const start = i;
      i += 1;
      while (i < source.length && isIdentPart(source.charCodeAt(i))) {
        i += 1;
      }
      const word = source.slice(start, i);
      if (prevSignificant !== '.' && isDeclarationKeyword(word)) {
        let look = i;
        while (look < source.length && (source[look] === ' ' || source[look] === '\t')) {
          look += 1;
        }
        if (source[look] === '(') {
          found.push(word);
          if (found.length > 1) return undefined;
        }
      }
      prevSignificant = word;
      continue;
    }

    prevSignificant = ch;
    i += 1;
  }

  return found.length === 1 ? found[0] : undefined;
}
