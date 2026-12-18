// Ported from DegenView src/model/webhook/policy.rs (GPL-3.0-only).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALERT_MESSAGE_PLACEHOLDERS,
  formatMessageNumber,
  formatMessageTimestamp,
  renderAlertMessage,
} from '../../alert/message/index.ts';
import {
  buildRequest,
  createWebhookPayload,
  JSON_CONTENT_TYPE,
  renderBodyTemplate,
  resolve,
  TEXT_CONTENT_TYPE,
} from './index.ts';

function header(name: string, value: string) {
  return { name, value };
}

describe('webhook request (DegenView policy.rs)', () => {
  it('templates_without_a_secret_resolve_as_written', () => {
    const result = resolve('https://example.com/hook', [header(' X-A ', ' 1 ')], undefined);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.resolved.url).toBe('https://example.com/hook');
      expect([result.resolved.headers[0]?.name, result.resolved.headers[0]?.value]).toEqual([
        'X-A',
        '1',
      ]);
    }
    // An unused secret is ignored.
    expect(resolve('https://example.com/hook', [], 'ignored').ok).toBe(true);
  });

  it('the_secret_lands_encoded_in_the_url_and_raw_in_headers', () => {
    const result = resolve(
      'https://example.com/hook/{{secret}}?token={{ SECRET }}',
      [header('Authorization', 'Bearer {{secret}}'), header('X-Plain', 'keep')],
      'a b/c&d',
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.resolved.url).toBe(
        'https://example.com/hook/a%20b%2Fc%26d?token=a%20b%2Fc%26d',
      );
      expect(result.resolved.headers[0]?.value).toBe('Bearer a b/c&d');
      expect(result.resolved.headers[1]?.value).toBe('keep');
    }
  });

  it('a_missing_or_empty_secret_fails_only_when_something_uses_it', () => {
    for (const secret of [undefined, '']) {
      expect(resolve('https://example.com/?t={{secret}}', [], secret)).toEqual({
        ok: false,
        error: 'secret_unavailable',
      });
      expect(resolve('https://example.com/', [header('X-K', '{{secret}}')], secret)).toEqual({
        ok: false,
        error: 'secret_unavailable',
      });
    }
    expect(resolve('https://example.com/', [], undefined).ok).toBe(true);
  });

  it('a_secret_cannot_smuggle_characters_into_a_header', () => {
    const headers = [header('X-Key', '{{secret}}')];
    expect(resolve('https://example.com/', headers, 'ünï')).toEqual({
      ok: false,
      error: 'invalid_header',
    });
    expect(resolve('https://example.com/', headers, 'a\r\nX-Evil: 1')).toEqual({
      ok: false,
      error: 'invalid_header',
    });
    expect(resolve('https://example.com/?k={{secret}}', [], 'ünï').ok).toBe(true);
  });

  it('resolution_reports_template_problems_before_touching_the_secret', () => {
    expect(resolve('', [], 's')).toEqual({ ok: false, error: 'invalid_url' });
    expect(resolve('ftp://x.com', [], 's')).toEqual({ ok: false, error: 'unsupported_scheme' });
    expect(resolve('https://x.com', [header('Content-Type', 'x')], 's')).toEqual({
      ok: false,
      error: 'invalid_header',
    });
    expect(resolve('https://{{secret}}.x.com', [], 's')).toEqual({
      ok: false,
      error: 'secret_in_host',
    });
  });

  it('the_body_is_the_message_and_only_the_content_type_depends_on_it', () => {
    const json = createWebhookPayload('{"event":"x"}');
    expect(json.contentType).toBe(JSON_CONTENT_TYPE);
    expect(json.body).toBe('{"event":"x"}');
    expect(createWebhookPayload('[1,2]').contentType).toBe(JSON_CONTENT_TYPE);
    expect(createWebhookPayload('  {"a":1}\n').contentType).toBe(JSON_CONTENT_TYPE);

    for (const text of [
      'BUY',
      '123',
      'true',
      'null',
      '"str"',
      'BTC alert: 1',
      '{not json}',
      '{"a":1} trailing',
      '',
    ]) {
      const payload = createWebhookPayload(text);
      expect(payload.contentType, JSON.stringify(text)).toBe(TEXT_CONTENT_TYPE);
      expect(payload.body).toBe(text);
    }
  });
});

describe('buildRequest', () => {
  it('sniffs Content-Type when isJson is false and bodyTemplate is absent', () => {
    const endpoint = {
      url: 'https://example.com/hook?key={{secret}}',
      method: 'POST' as const,
      headers: [
        { name: 'Authorization', value: 'Bearer {{secret}}' },
        { name: '  ', value: ' ' }, // blank row is ignored
      ],
      isJson: false,
    };

    const plain = buildRequest(endpoint, 'tok/1', { message: 'BTC alert: 100500' });
    expect(plain).toEqual({
      ok: true,
      request: {
        method: 'POST',
        url: 'https://example.com/hook?key=tok%2F1',
        headers: [{ name: 'Authorization', value: 'Bearer tok/1' }],
        body: 'BTC alert: 100500',
        contentType: TEXT_CONTENT_TYPE,
      },
    });

    const json = buildRequest(endpoint, 'tok/1', { message: '{"side":"buy"}' });
    expect(json.ok).toBe(true);
    if (json.ok) {
      expect(json.request.contentType).toBe(JSON_CONTENT_TYPE);
      expect(json.request.body).toBe('{"side":"buy"}');
    }
  });

  it('JSON-escapes every substituted value when isJson is true', () => {
    const endpoint = {
      url: 'https://bot.example.com/hooks/tv',
      method: 'PUT' as const,
      headers: [{ name: 'X-Source', value: 'live-market-charts' }],
      bodyTemplate: '{"content":"{{message}}","ticker":"{{ticker}}","price":{{close}}}',
      isJson: true,
    };

    const built = buildRequest(endpoint, undefined, {
      message: 'Line 1 "quoted"\nLine 2\\path\t\u0007',
      ticker: 'BTC"USDT',
      close: 100_500.25,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request.method).toBe('PUT');
      expect(built.request.contentType).toBe(JSON_CONTENT_TYPE);
      expect(JSON.parse(built.request.body)).toEqual({
        content: 'Line 1 "quoted"\nLine 2\\path\t\u0007',
        ticker: 'BTC"USDT',
        price: 100_500.25,
      });
    }
  });

  it('sniffs Content-Type after placeholder expansion when isJson is false with bodyTemplate', () => {
    const endpoint = {
      url: 'https://example.com/hook',
      method: 'POST' as const,
      headers: [],
      bodyTemplate: '{"ticker":"{{ticker}}","close":{{close}}}',
      isJson: false,
    };

    const built = buildRequest(endpoint, undefined, {
      message: 'ignored',
      ticker: 'BTCUSDT',
      close: 70_020.5,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request.body).toBe('{"ticker":"BTCUSDT","close":70020.5}');
      expect(built.request.contentType).toBe(JSON_CONTENT_TYPE);
    }

    const plainEndpoint = {
      ...endpoint,
      bodyTemplate: '{{exchange}} {{ticker}}: {{message}} ({{interval}})',
    };
    const plain = buildRequest(plainEndpoint, undefined, {
      message: 'crossed 70k',
      exchange: 'Binance',
      ticker: 'BTCUSDT',
      interval: '60',
    });
    expect(plain.ok).toBe(true);
    if (plain.ok) {
      expect(plain.request.body).toBe('Binance BTCUSDT: crossed 70k (60)');
      expect(plain.request.contentType).toBe(TEXT_CONTENT_TYPE);
    }
  });

  it('never substitutes {{secret}} into body templates and does not rescan substituted values', () => {
    const rendered = renderBodyTemplate(
      '{{message}}|{{ticker}}|{{secret}}|{{unknown}}|{{{{close}}',
      {
        message: '{{close}}',
        ticker: 'BTC',
        close: 42,
      },
      false,
    );
    expect(rendered).toBe('{{close}}|BTC|{{secret}}|{{unknown}}|{{42');
  });

  it('formats all numeric and string placeholders cleanly', () => {
    const rendered = renderBodyTemplate(
      '{{open}};{{high}};{{low}};{{close}};{{volume}};{{time}};{{timenow}}',
      {
        message: '',
        open: 100_000.5,
        high: 1e21,
        low: 0.000_002_78,
        close: -0,
        volume: Number.POSITIVE_INFINITY,
        time: '2024-05-01T13:45:30Z',
        timenow: '2024-05-01T13:46:30Z',
      },
      false,
    );
    expect(rendered).toBe(
      '100000.5;1000000000000000000000;0.00000278;0;;2024-05-01T13:45:30Z;2024-05-01T13:46:30Z',
    );
  });

  it('rounds 12-decimal numeric ties half-to-even via @md/core/alert/message', () => {
    // 2^-13 = 0.0001220703125 is an exact tie at 12 decimals; JS toFixed(12) would yield ...313,
    // while Rust's `{value:.12}` rounds half-to-even (...312). 3 * 2^-13 = 0.0003662109375 rounds
    // up to even (...938).
    const rendered = renderBodyTemplate(
      '{{open}};{{high}};{{low}};{{close}};{{volume}}',
      {
        message: '',
        open: 2 ** -13,
        high: -(2 ** -13),
        low: 3 * 2 ** -13,
        close: -(3 * 2 ** -13),
        volume: 1 / 3,
      },
      false,
    );
    expect(rendered).toBe(
      '0.000122070312;-0.000122070312;0.000366210938;-0.000366210938;0.333333333333',
    );

    // Small values, negative zero rounding, non-finite values, and pre-formatted strings.
    expect(
      renderBodyTemplate(
        '{{open}};{{high}};{{low}};{{close}};{{volume}}',
        {
          message: '',
          open: 1e-7,
          high: -1e-13,
          low: Number.NaN,
          close: Number.NEGATIVE_INFINITY,
          volume: '121480.37',
        },
        false,
      ),
    ).toBe('0.0000001;0;;;121480.37');
  });

  it('matches renderAlertMessage across every documented alert placeholder', () => {
    const barMs = 1_714_571_130_000;
    const nowMs = barMs + 60_000;
    const template = ALERT_MESSAGE_PLACEHOLDERS.map((name) => `${name}={{${name}}}`).join(';');
    const alertOutput = renderAlertMessage(template, {
      ticker: 'BTCUSDT',
      exchange: 'Binance',
      interval: '60',
      open: 100_000.5,
      high: 101_000,
      low: 2 ** -13,
      close: 121_480.37,
      volume: 12,
      timeMs: barMs,
      nowMs,
    });
    const webhookOutput = renderBodyTemplate(
      template,
      {
        message: 'unused',
        ticker: 'BTCUSDT',
        exchange: 'Binance',
        interval: '60',
        open: 100_000.5,
        high: 101_000,
        low: 2 ** -13,
        close: 121_480.37,
        volume: 12,
        time: formatMessageTimestamp(barMs),
        timenow: formatMessageTimestamp(nowMs),
      },
      false,
    );
    expect(webhookOutput).toBe(alertOutput);
  });

  it('property: numeric placeholders match formatMessageNumber, including dyadic 12-decimal ties', () => {
    const numericArb = fc.oneof(
      fc.double({ noDefaultInfinity: false, noNaN: false }),
      fc.integer({ min: -10_000, max: 10_000 }).map((k) => (2 * k + 1) * 2 ** -13),
    );
    fc.assert(
      fc.property(numericArb, (value) => {
        expect(renderBodyTemplate('{{close}}', { message: '', close: value }, false)).toBe(
          formatMessageNumber(value),
        );
      }),
      { numRuns: 300 },
    );
  });

  it('property: JSON-escaped rendering always yields valid JSON preserving arbitrary values without rescanning', () => {
    const trickyStringArb = fc.oneof(
      fc.string({ maxLength: 80 }),
      fc.constantFrom(
        '{{close}}',
        '{{message}}',
        '{{ticker}}',
        '{{secret}}',
        'a"b\\c\nd\te\u0000\u001f',
      ),
    );
    fc.assert(
      fc.property(
        trickyStringArb,
        trickyStringArb,
        trickyStringArb,
        fc.double({ min: -1e12, max: 1e12, noNaN: true, noDefaultInfinity: true }),
        (message, ticker, exchange, close) => {
          const body = renderBodyTemplate(
            '{"message":"{{message}}","ticker":"{{ticker}}","exchange":"{{exchange}}","close":{{close}}}',
            { message, ticker, exchange, close },
            true,
          );
          const parsed: unknown = JSON.parse(body);
          expect(parsed).toEqual({
            message,
            ticker,
            exchange,
            close: Number(formatMessageNumber(close)),
          });
        },
      ),
      { numRuns: 200 },
    );
  });
});
