// The characters a text shown to someone else never holds, and how a market is spelled.
import { describe, expect, it } from 'vitest';
import { hasHiddenControls, isPlainSymbol } from './index.ts';

/** One of each kind of hidden control, by what it is. */
const HIDDEN: readonly (readonly [string, string])[] = [
  ['NUL', '\u{0}'],
  ['backspace', '\u{8}'],
  ['vertical tab', '\u{B}'],
  ['carriage return', '\r'],
  ['escape', '\u{1B}'],
  ['delete', '\u{7F}'],
  ['next line (C1)', '\u{85}'],
  ['C1 end', '\u{9F}'],
  ['line separator', '\u{2028}'],
  ['paragraph separator', '\u{2029}'],
  ['left-to-right embedding', '\u{202A}'],
  ['right-to-left embedding', '\u{202B}'],
  ['pop directional formatting', '\u{202C}'],
  ['left-to-right override', '\u{202D}'],
  ['right-to-left override', '\u{202E}'],
  ['left-to-right isolate', '\u{2066}'],
  ['right-to-left isolate', '\u{2067}'],
  ['first strong isolate', '\u{2068}'],
  ['pop directional isolate', '\u{2069}'],
];

/** Texts that hold no hidden control, however they look. */
const PLAIN: readonly string[] = [
  'Bitcoin breakout',
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  'javascript:alert(1)',
  '=HYPERLINK("https://example.invalid","x")',
  '{"__proto__":{"polluted":true}}',
  'שלום עולם\u{200F}',
  'left\u{200E}right',
  'family \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}',
  'ﻻ \u{200C}',
  '币安人生',
  '\u{A0}non-breaking',
];

describe('hidden controls', () => {
  it.each(HIDDEN)('finds a %s, alone or inside text, on one line and on several', (_, control) => {
    for (const text of [control, `BTC${control}USDT`, `${control}start`, `end${control}`]) {
      expect(hasHiddenControls(text)).toBe(true);
      expect(hasHiddenControls(text, true)).toBe(true);
    }
  });

  it('takes the tab and the line feed as controls on one line, and as text on several', () => {
    for (const text of ['a\tb', 'first\nsecond', '\n', '\t']) {
      expect(hasHiddenControls(text)).toBe(true);
      expect(hasHiddenControls(text, true)).toBe(false);
    }
  });

  it.each(PLAIN)('finds none in %j', (text) => {
    expect(hasHiddenControls(text)).toBe(false);
    expect(hasHiddenControls(text, true)).toBe(false);
  });
});

describe('plain symbols', () => {
  it.each([
    'BTCUSDT',
    'BTC-USDT',
    'BTC_USDT',
    'BTC/USDT',
    'xyz:NVDA',
    '@107',
    'GOLD(XAUT)USDC',
    'BTCUSDT_261225',
    '币安人生USDT',
    'eth:0x1f98431c8ad98523631ae4a59f267346ea31f984',
  ])('takes %s', (symbol) => {
    expect(isPlainSymbol(symbol)).toBe(true);
  });

  it.each([
    ['a space', 'BTC USDT'],
    ['a tab', 'BTC\tUSDT'],
    ['a line feed', 'BTC\nUSDT'],
    ['a no-break space', 'BTC\u{A0}USDT'],
    ['an ideographic space', 'BTC\u{3000}USDT'],
    ['a NUL', 'BTC\u{0}'],
    ['a right-to-left override', '\u{202E}TDSU'],
    ['an isolate', 'BTC\u{2066}'],
    ['a zero-width space', 'BTC\u{200B}USDT'],
    ['a zero-width joiner', 'BTC\u{200D}USDT'],
    ['a byte-order mark', '\u{FEFF}BTCUSDT'],
    ['a soft hyphen', 'BTC\u{AD}USDT'],
    ['a private-use code point', 'BTC\u{E000}'],
    ['a lone surrogate', `BTC${String.fromCharCode(0xd800)}`],
    ['words of a message', 'Visit example.invalid for free BTC'],
  ])('refuses one with %s', (_, symbol) => {
    expect(isPlainSymbol(symbol)).toBe(false);
  });
});
