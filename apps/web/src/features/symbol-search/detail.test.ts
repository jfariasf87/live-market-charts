// Ported from DegenView src/ui/chart/symbol_picker/detail.rs and search.rs
// (`related_markets_leave_out_the_one_asked_about_and_other_assets`) (GPL-3.0-only).
// The detail panel's figures and its "Also trades as" list. DegenView's tests of a prediction
// event's figures (`money_is_written_the_short_way`,
// `an_event_shows_only_the_figures_the_provider_gave`) have nothing to test here.
import { describe, expect, it } from 'vitest';
import {
  alsoTradesAs,
  amount,
  changeText,
  changeTone,
  compactDollars,
  relatedMarkets,
  signedChange,
  signedPercent,
} from './detail.ts';
import { hit, pair } from './testing.tsx';

describe('detail', () => {
  it('changes_carry_their_sign', () => {
    const coin = 'binance';
    expect(signedChange(208.124, 76_075.7, coin)).toBe('+208.12');
    expect(signedChange(-12.5, 1.0, coin)).toBe('-12.50');
    expect(signedChange(0.00059, 0.15496, coin)).toBe('+0.00059');
    expect(signedChange(-0.00123456, 0.15496, coin)).toBe('-0.00123456');
    expect(signedChange(0.0, 0.15496, coin)).toBe('0.00');
    expect(signedChange(1_234.5, 76_075.7, coin)).toBe('+1,234.50');
    expect(signedChange(1.15, 228.4, 'alpaca')).toBe('+1.15');
    expect(amount('alpaca', 228.4)).toBe('228.40');
    expect(amount(coin, 0.5)).toBe('0.500000');
    expect(signedPercent(0.2749)).toBe('+0.27%');
    expect(signedPercent(-3.0)).toBe('-3.00%');
    expect(signedPercent(0.0)).toBe('0.00%');
  });

  it('the_percent_is_kept_when_the_amount_does_not_fit', () => {
    expect(changeText('+0.00059', '+0.38%', () => true)).toBe('+0.00059 (+0.38%)');
    expect(changeText('+0.00059', '+0.38%', (text) => text.length <= 8)).toBe('+0.38%');
    expect(changeText(null, '+0.38%', () => true)).toBe('+0.38%');
  });

  it('a_move_up_is_green_and_down_red', () => {
    expect(changeTone(1.0)).toBe('up');
    expect(changeTone(-1.0)).toBe('down');
    expect(changeTone(0.0)).not.toBe('up');
  });

  it('related_markets_leave_out_the_one_asked_about_and_other_assets', () => {
    const btc = pair('binance', 'BTCUSDT', 'BTC', 'USDT');
    const found = alsoTradesAs([btc, pair('coinbase', 'BTC-USD', 'BTC', 'USD')], btc);
    expect(found).toHaveLength(1);
    expect(found[0]?.symbol).toBe('BTC-USD');
  });

  it('relates only the asset’s dollar markets on the exchanges, seven at most', () => {
    const answers = [
      pair('binance', 'BTCUSDT', 'BTC', 'USDT'),
      pair('binance', 'BTCTRY', 'BTC', 'TRY'),
      pair('binance', 'ETHBTC', 'ETH', 'BTC'),
      pair('dex_screener', 'BTC/USDC', 'BTC', 'USDC'),
      hit('coin_gecko', 'BTC', 'bitcoin'),
      ...['USD', 'USDT', 'USDC', 'DAI', 'FDUSD', 'TUSD', 'USDP'].map((quote) =>
        pair('coinbase', `BTC-${quote}`, 'BTC', quote),
      ),
    ];
    expect(relatedMarkets(answers, 'BTC').map((each) => each.symbol)).toEqual([
      'BTCUSDT',
      'BTC-USD',
      'BTC-USDT',
      'BTC-USDC',
      'BTC-DAI',
      'BTC-FDUSD',
      'BTC-TUSD',
    ]);
    expect(relatedMarkets(answers, 'btc')).toHaveLength(7);
  });

  it('writes dollar totals short, in the unit the rounded number reaches', () => {
    expect(compactDollars(900)).toBe('$900');
    expect(compactDollars(0)).toBe('$0');
    expect(compactDollars(450_000)).toBe('$450.0K');
    expect(compactDollars(1_234_567)).toBe('$1.2M');
    expect(compactDollars(12_500_000_000)).toBe('$12.5B');
    // Never a thousand of a unit: these read $1000, $1000.0K and $1000.0M before.
    expect(compactDollars(999.5)).toBe('$1.0K');
    expect(compactDollars(999.4)).toBe('$999');
    expect(compactDollars(999_950)).toBe('$1.0M');
    expect(compactDollars(999_949)).toBe('$999.9K');
    expect(compactDollars(999_950_000)).toBe('$1.0B');
    expect(compactDollars(-0.2)).toBe('$0');
  });
});
