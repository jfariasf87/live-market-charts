// Text made fit to show someone else: the hidden controls go, everything else stays.
import { hasHiddenControls } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { cmcTitle, displaySymbol } from '../market/instrument/index.ts';
import { withoutHiddenControls } from './index.ts';

const EVERY_HIDDEN =
  '\u{0}\u{8}\u{B}\r\u{1B}\u{7F}\u{85}\u{9F}\u{2028}\u{2029}\u{202A}\u{202B}\u{202C}\u{202D}\u{202E}\u{2066}\u{2067}\u{2068}\u{2069}';

describe('withoutHiddenControls', () => {
  it('drops every hidden control, wherever it is, and leaves no other change', () => {
    const text = `${EVERY_HIDDEN}Buy\u{202E} BTC${EVERY_HIDDEN} now${EVERY_HIDDEN}`;
    expect(withoutHiddenControls(text)).toBe('Buy BTC now');
    expect(withoutHiddenControls(text, true)).toBe('Buy BTC now');
    expect(hasHiddenControls(withoutHiddenControls(EVERY_HIDDEN))).toBe(false);
  });

  it('drops tabs and line feeds on one line, keeps them on several', () => {
    expect(withoutHiddenControls('a\tb\nc')).toBe('abc');
    expect(withoutHiddenControls('a\tb\nc\r\n', true)).toBe('a\tb\nc\n');
  });

  it.each([
    '<script>alert(1)</script>',
    'שלום\u{200F} עולם',
    'left\u{200E}right',
    '\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}',
    '币安人生',
    '',
  ])('keeps %j as it is', (text) => {
    expect(withoutHiddenControls(text)).toBe(text);
    expect(withoutHiddenControls(text, true)).toBe(text);
  });
});

describe('a CoinMarketCap key named after an object member', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'reads %s as itself, not as a function of Object',
    (key) => {
      expect(cmcTitle(key)).toBe(key);
      expect(displaySymbol('coin_market_cap', key)).toBe(key);
    },
  );

  it('still reads its own keys as their titles', () => {
    expect(cmcTitle('cmc.fear_and_greed_latest')).toBe('Fear & Greed Index');
  });
});
