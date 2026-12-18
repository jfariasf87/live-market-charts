// Ported from DegenView src/model/alert/message.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import {
  ALERT_MESSAGE_PLACEHOLDERS,
  type AlertMessageContext,
  contextForPriceEvent,
  DEFAULT_PRICE_ALERT_MESSAGE,
  formatMessageNumber,
  formatMessageTimestamp,
  type PriceAlertMessageEvent,
  renderAlertMessage,
  renderForPriceEvent,
  renderPlaceholders,
  tradingViewInterval,
  webhookTemplate,
} from './index.ts';

describe('the one placeholder renderer', () => {
  it('escapes only what it substitutes, never rescans a value, and keeps unknown names', () => {
    const values: Record<string, string> = { quote: '"x"', nested: '{{quote}}' };
    const json = (value: string): string => JSON.stringify(value).slice(1, -1);
    expect(
      renderPlaceholders(
        '{"a":"{{quote}}","b":"{{nested}}","c":"{{unknown}}"}',
        (name) => values[name],
        json,
      ),
    ).toBe('{"a":"\\"x\\"","b":"{{quote}}","c":"{{unknown}}"}');
    // Without an escape the values go in as they are.
    expect(renderPlaceholders('{{quote}}', (name) => values[name])).toBe('"x"');
  });
});

// 2024-05-01 13:45:30 UTC.
const BAR = 1_714_571_130_000;

function sampleContext(): AlertMessageContext {
  return {
    ticker: 'BTCUSDT',
    exchange: 'Binance',
    interval: '60',
    open: 100_000.5,
    high: 101_000.0,
    low: 0.000_002_78,
    close: 100_500.25,
    volume: 12.0,
    timeMs: BAR,
    nowMs: BAR + 60_000,
  };
}

function sampleEvent(withCandle: boolean): PriceAlertMessageEvent {
  return {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    ...(withCandle
      ? {
          candle: {
            openTime: 1_714_571_130_000,
            open: 69_900.0,
            high: 70_100.0,
            low: 69_800.0,
            close: 70_020.5,
            volume: 12.0,
            timeframe: '1h',
          },
        }
      : {}),
  };
}

describe('alert message (message.rs)', () => {
  it('every_documented_placeholder_resolves', () => {
    const all = ALERT_MESSAGE_PLACEHOLDERS.map((name) => `${name}={{${name}}}`).join(';');
    expect(renderAlertMessage(all, sampleContext())).toBe(
      'ticker=BTCUSDT;exchange=Binance;open=100000.5;high=101000;low=0.00000278;' +
        'close=100500.25;volume=12;time=2024-05-01T13:45:30Z;timenow=2024-05-01T13:46:30Z;interval=60',
    );
    expect(renderAlertMessage(DEFAULT_PRICE_ALERT_MESSAGE, sampleContext())).toBe(
      'BTCUSDT alert: 100500.25',
    );
  });

  it('unknown_unclosed_and_spaced_tokens_stay_as_written', () => {
    const ctx = sampleContext();
    for (const text of [
      '{{plot_0}}',
      '{{strategy.position_size}}',
      '{{ close }}',
      '{{close',
      '{{}}',
      '}}{{',
      '{{CLOSE}}',
      '{close}',
      'no tokens',
      '',
    ]) {
      expect(renderAlertMessage(text, ctx), JSON.stringify(text)).toBe(text);
    }
  });

  it('a_value_the_trigger_did_not_carry_is_left_as_the_literal_placeholder', () => {
    const sparse: AlertMessageContext = {
      ticker: 'X',
      nowMs: BAR,
    };
    expect(
      renderAlertMessage('{{ticker}} {{open}} {{time}} {{interval}} {{timenow}}', sparse),
    ).toBe('X {{open}} {{time}} {{interval}} 2024-05-01T13:45:30Z');
  });

  it('substituted_values_are_never_rescanned', () => {
    const tricky: AlertMessageContext = {
      ticker: '{{close}}',
      close: 1.0,
      nowMs: 0,
    };
    expect(renderAlertMessage('{{ticker}} {{close}}', tricky)).toBe('{{close}} 1');
    // A brace right before a token does not hide it.
    expect(renderAlertMessage('{{{{close}}', tricky)).toBe('{{1');
    expect(renderAlertMessage('{{{close}}}', tricky)).toBe('{1}');
  });

  it('text_around_tokens_and_unicode_survive', () => {
    const ctx = sampleContext();
    expect(renderAlertMessage('🚀 {{ticker}} → {{close}}€\n{"k":"{{ticker}}"}', ctx)).toBe(
      '🚀 BTCUSDT → 100500.25€\n{"k":"BTCUSDT"}',
    );
  });

  it('numbers_are_plain_decimals', () => {
    expect(formatMessageNumber(100_000.5)).toBe('100000.5');
    expect(formatMessageNumber(0.000_002_78)).toBe('0.00000278');
    expect(formatMessageNumber(12.0)).toBe('12');
    expect(formatMessageNumber(-1.5)).toBe('-1.5');
    expect(formatMessageNumber(-0.0)).toBe('0');
    expect(formatMessageNumber(1e21)).toBe('1000000000000000000000');
    expect(formatMessageNumber(1.0 / 3.0)).toBe('0.333333333333');
    expect(formatMessageNumber(121_480.37)).toBe('121480.37');
    expect(formatMessageNumber(83_356.01)).toBe('83356.01');
    expect(formatMessageNumber(Number.NaN)).toBe('');
    expect(formatMessageNumber(Number.POSITIVE_INFINITY)).toBe('');
    const infinite: AlertMessageContext = {
      close: Number.POSITIVE_INFINITY,
      nowMs: 0,
    };
    expect(renderAlertMessage('[{{close}}]', infinite)).toBe('[]');
  });

  it("rounds twelve places the way Rust's {:.12} does", () => {
    // 2^-13 = 0.0001220703125 is an exact tie at twelve places; `toFixed` would end in 3.
    expect(formatMessageNumber(2 ** -13)).toBe('0.000122070312');
    expect(formatMessageNumber(-(2 ** -13))).toBe('-0.000122070312');
  });

  it('timestamps_are_iso_8601_utc', () => {
    expect(formatMessageTimestamp(0)).toBe('1970-01-01T00:00:00Z');
    expect(formatMessageTimestamp(BAR)).toBe('2024-05-01T13:45:30Z');
    expect(formatMessageTimestamp(-1_000)).toBe('1969-12-31T23:59:59Z');
  });

  it('intervals_map_to_trading_views_names', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['1m', '1'],
      ['15m', '15'],
      ['1h', '60'],
      ['4h', '240'],
      ['1d', 'D'],
      ['1D', 'D'],
      ['3d', '3D'],
      ['3D', '3D'],
      ['1w', 'W'],
      ['1W', 'W'],
      ['1M', 'M'],
      ['3M', '3M'],
      ['1Y', '12M'],
      ['weird', 'weird'],
      ['', ''],
      ['m', 'm'],
    ];
    for (const [ours, theirs] of cases) {
      expect(tradingViewInterval(ours), ours).toBe(theirs);
    }
  });

  it('an_empty_alert_message_falls_back_to_the_default_template', () => {
    expect(webhookTemplate(undefined)).toBe('{{ticker}} alert: {{close}}');
    expect(webhookTemplate('')).toBe('{{ticker}} alert: {{close}}');
    expect(webhookTemplate('BUY {{ticker}}')).toBe('BUY {{ticker}}');
  });

  it('close_is_the_candles_close_and_catch_up_events_keep_their_placeholders', () => {
    const live = sampleEvent(true);
    expect(renderForPriceEvent(undefined, live, BAR)).toBe('BTCUSDT alert: 70020.5');
    expect(renderForPriceEvent('{{exchange}} {{open}} {{interval}} {{time}}', live, BAR)).toBe(
      'Binance 69900 60 2024-05-01T13:45:30Z',
    );

    const catchUp = sampleEvent(false);
    expect(contextForPriceEvent(catchUp, BAR).close).toBeUndefined();
    expect(renderForPriceEvent('{{ticker}} {{close}} {{time}}', catchUp, BAR)).toBe(
      'BTCUSDT {{close}} {{time}}',
    );
  });

  it('resolves {{ticker}} via canonical apiSymbol for aliased Binance spellings', () => {
    for (const symbol of ['BTC', 'btcusdt', 'BTC/USDT']) {
      expect(contextForPriceEvent({ market: { source: 'binance', symbol } }, BAR).ticker).toBe(
        'BTCUSDT',
      );
    }
  });
});
