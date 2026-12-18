// Ported from DegenView src/service/market/fx_rates.rs (GPL-3.0-only).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { valueSelection } from '@md/core/portfolio/valuation';
import type { Candle, EpochMs } from '@md/protocol/base';
import type { Portfolio, PortfolioTransaction } from '@md/protocol/portfolio';
import { describe, expect, it } from 'vitest';
import {
  BITSTAMP_BATCH,
  crossRate,
  DAY_MS,
  type DailyClose,
  dayKey,
  FxRateService,
  type FxTransport,
  fxErrorMessage,
  isRetryableStatus,
  mergeCloses,
  parseBitstamp,
  parseDay,
  retryDelay,
  startOfDay,
  type TransportResult,
} from './rates.ts';

const T0 = 1_709_649_000_000; // 2024-03-05 14:30 UTC
const DAY = 1_709_596_800_000; // 2024-03-05 00:00 UTC

class FakeTransport implements FxTransport {
  readonly replies = new Map<string, TransportResult[]>();
  readonly calls: string[] = [];

  on(fragment: string, reply: TransportResult): void {
    const queue = this.replies.get(fragment) ?? [];
    queue.push(reply);
    this.replies.set(fragment, queue);
  }

  ok(fragment: string, body: string): void {
    this.on(fragment, { ok: true, reply: { status: 200, body } });
  }

  async get(url: string): Promise<TransportResult> {
    this.calls.push(url);
    let bestFragment = '';
    let bestQueue: TransportResult[] | undefined;
    for (const [fragment, queue] of this.replies) {
      if (url.includes(fragment) && fragment.length >= bestFragment.length) {
        bestFragment = fragment;
        bestQueue = queue;
      }
    }
    if (bestQueue === undefined || bestQueue.length === 0) {
      return { ok: false, error: { kind: 'fatal', message: `no reply for ${url}` } };
    }
    const next = bestQueue.length > 1 ? bestQueue.shift() : bestQueue[0];
    return next ?? { ok: false, error: { kind: 'fatal', message: `no reply for ${url}` } };
  }
}

function fixture(directory?: string) {
  const transport = new FakeTransport();
  let nowMs = T0;
  const sleeps: number[] = [];
  let spot: number | undefined = 50_000;
  const service = new FxRateService({
    transport,
    btcSpot: () => spot,
    now: () => nowMs,
    sleep: async (seconds) => {
      sleeps.push(seconds);
    },
    ...(directory !== undefined ? { directory } : {}),
  });
  return {
    transport,
    sleeps,
    service,
    advance(ms: number) {
      nowMs += ms;
    },
    setSpot(value: number | undefined) {
      spot = value;
    },
  };
}

function currentBody(): string {
  return '[{"quote":"EUR","rate":0.5},{"quote":"GBP","rate":0.8},{"quote":"JPY","rate":150},{"quote":"CHF","rate":0.9}]';
}

function historyBody(rows: readonly (readonly [string, string, number])[]): string {
  return JSON.stringify(rows.map(([date, quote, rate]) => ({ date, quote, rate })));
}

function bitstamp(rows: readonly (readonly [number, number])[]): string {
  return JSON.stringify({
    data: {
      pair: 'BTC/USD',
      ohlc: rows.map(([seconds, close]) => ({ timestamp: String(seconds), close: String(close) })),
    },
  });
}

describe('fx_rates (ported from DegenView src/service/market/fx_rates.rs)', () => {
  it('cross_rates_go_through_dollars', () => {
    const fiat = { EUR: 0.5, GBP: 0.8 };
    expect(crossRate('usd', 'eur', fiat)).toBe(0.5);
    expect(crossRate('eur', 'usd', fiat)).toBe(2.0);
    expect(crossRate('eur', 'gbp', fiat)).toBe(1.6);
    expect(crossRate('btc', 'usd', fiat, 50_000)).toBe(50_000);
    expect(crossRate('usd', 'btc', fiat, 50_000)).toBe(1 / 50_000);
    expect(crossRate('btc', 'eur', fiat, 50_000)).toBe(25_000);
    expect(crossRate('btc', 'usd', fiat)).toBeUndefined();
    expect(crossRate('usd', 'jpy', fiat)).toBeUndefined();
  });

  it('days_and_retry_delays', () => {
    expect(dayKey(T0)).toBe('2024-03-05');
    expect(startOfDay(T0)).toBe(DAY);
    expect(dayKey(-1)).toBe('1969-12-31');
    expect(parseDay('2024-03-05')).toBe(DAY);
    expect(retryDelay(0)).toBe(0.5);
    expect(retryDelay(1)).toBe(1.0);
    expect(retryDelay(5)).toBe(4.0);
    expect(retryDelay(0, 30.0)).toBe(10.0);
    expect(retryDelay(0, -3.0)).toBe(0.0);
    expect(isRetryableStatus(429) && isRetryableStatus(503) && !isRetryableStatus(404)).toBe(true);
  });

  it('the_same_currency_needs_no_lookup', async () => {
    const f = fixture();
    const res = await f.service.conversion('eur', 'eur', DAY);
    expect(res).toEqual({
      ok: true,
      value: { rate: 1, observationMs: DAY, isCached: false },
    });
    expect(f.transport.calls).toEqual([]);
  });

  it('current_rates_fetch_once_then_serve_from_cache', async () => {
    const f = fixture();
    f.transport.ok('quotes=EUR', currentBody());
    const first = await f.service.conversion('usd', 'eur');
    expect(first).toEqual({
      ok: true,
      value: { rate: 0.5, observationMs: T0, isCached: false },
    });
    f.advance(60_000);
    const second = await f.service.conversion('eur', 'usd');
    expect(second).toEqual({
      ok: true,
      value: { rate: 2.0, observationMs: T0, isCached: true },
    });
    expect(f.transport.calls).toHaveLength(1);
    expect(f.service.rate('usd', 'gbp')).toBe(0.8);
  });

  it('stale_rates_refresh_and_a_failed_refresh_keeps_serving_for_five_days', async () => {
    const f = fixture();
    f.transport.ok('quotes=EUR', currentBody());
    await f.service.conversion('usd', 'eur');
    f.advance(2 * DAY_MS);
    f.transport.replies.clear();
    f.transport.on('quotes=EUR', { ok: false, error: { kind: 'fatal', message: 'down' } });
    const served = await f.service.conversion('usd', 'eur');
    expect(served.ok).toBe(true);

    const g = fixture();
    g.transport.ok('quotes=EUR', currentBody());
    await g.service.conversion('usd', 'eur');
    g.advance(6 * DAY_MS);
    g.transport.replies.clear();
    const expired = await g.service.conversion('usd', 'eur');
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.error.kind).toBe('rate_unavailable');
    }
  });

  it('a_first_fetch_that_fails_is_an_error', async () => {
    const f = fixture();
    f.transport.on('quotes=EUR', { ok: false, error: { kind: 'fatal', message: 'offline' } });
    const res = await f.service.conversion('usd', 'eur');
    expect(res).toEqual({ ok: false, error: { kind: 'network', message: 'offline' } });
    if (!res.ok) expect(fxErrorMessage(res.error)).toContain('offline');
  });

  it('failures_retry_with_backoff_until_four_attempts', async () => {
    const f = fixture();
    f.transport.on('quotes=EUR', { ok: true, reply: { status: 503, body: '' } });
    const res503 = await f.service.conversion('usd', 'eur');
    expect(res503).toEqual({ ok: false, error: { kind: 'http', status: 503 } });
    expect(f.transport.calls).toHaveLength(4);
    expect(f.sleeps).toEqual([0.5, 1.0, 2.0]);

    const f404 = fixture();
    f404.transport.on('quotes=EUR', { ok: true, reply: { status: 404, body: '' } });
    expect(await f404.service.conversion('usd', 'eur')).toEqual({
      ok: false,
      error: { kind: 'http', status: 404 },
    });
    expect(f404.transport.calls).toHaveLength(1);

    const f429 = fixture();
    f429.transport.on('quotes=EUR', {
      ok: true,
      reply: { status: 429, body: '', retryAfter: 2.0 },
    });
    f429.transport.ok('quotes=EUR', currentBody());
    const okAfter429 = await f429.service.conversion('usd', 'eur');
    expect(okAfter429.ok && okAfter429.value.rate).toBe(0.5);
    expect(f429.sleeps).toEqual([2.0]);

    const fRetry = fixture();
    fRetry.transport.on('quotes=EUR', {
      ok: false,
      error: { kind: 'retryable', message: 'reset' },
    });
    fRetry.transport.ok('quotes=EUR', currentBody());
    const okAfterReset = await fRetry.service.conversion('usd', 'eur');
    expect(okAfterReset.ok && okAfterReset.value.rate).toBe(0.5);
  });

  it('a_historical_rate_falls_back_up_to_a_week_and_is_cached', async () => {
    const f = fixture();
    f.transport.ok(
      'from=2024-02-27&to=2024-03-05',
      historyBody([
        ['2024-03-01', 'EUR', 0.9],
        ['2024-03-01', 'GBP', 0.8],
      ]),
    );
    const first = await f.service.conversion('usd', 'eur', T0);
    expect(first).toEqual({
      ok: true,
      value: { rate: 0.9, observationMs: parseDay('2024-03-01') ?? 0, isCached: false },
    });
    const again = await f.service.conversion('usd', 'eur', T0);
    expect(again.ok && again.value.isCached).toBe(true);
    expect(f.transport.calls).toHaveLength(1);
    const cross = await f.service.conversion('eur', 'gbp', DAY);
    expect(cross.ok && cross.value.rate).toBeCloseTo(0.8 / 0.9, 12);
  });

  it('a_date_with_nothing_within_a_week_is_unavailable', async () => {
    const f = fixture();
    f.transport.ok('from=2024-02-27', historyBody([['2024-02-20', 'EUR', 0.9]]));
    const res = await f.service.conversion('usd', 'eur', T0);
    expect(res).toEqual({
      ok: false,
      error: { kind: 'rate_unavailable', from: 'usd', to: 'eur', dateMs: T0 },
    });
    if (!res.ok) {
      expect(fxErrorMessage(res.error)).toBe(
        'Exchange rate from USD to EUR is unavailable for 2024-03-05.',
      );
    }
  });

  it('many_dates_cost_one_request_and_report_per_date', async () => {
    const f = fixture();
    f.transport.ok(
      'from=2024-02-24&to=2024-03-05',
      historyBody([
        ['2024-03-01', 'EUR', 0.9],
        ['2024-03-04', 'EUR', 0.92],
        ['2024-03-05', 'EUR', 0.93],
      ]),
    );
    const dates = [DAY - 3 * DAY_MS, DAY - DAY_MS, DAY + 3_600_000, DAY + 7_200_000];
    const results = await f.service.conversions('usd', 'eur', dates);
    expect(f.transport.calls).toHaveLength(1);
    expect(results.size).toBe(4);
    const r0 = results.get(dates[0] ?? 0);
    const r1 = results.get(dates[1] ?? 0);
    const r2 = results.get(dates[2] ?? 0);
    expect(r0?.ok && r0.value.rate).toBe(0.9);
    expect(r1?.ok && r1.value.rate).toBe(0.92);
    expect(r2?.ok && r2.value.rate).toBe(0.93);
    expect(r2?.ok && r2.value.isCached).toBe(false);

    const again = await f.service.conversions('usd', 'eur', dates);
    const a1 = again.get(dates[1] ?? 0);
    expect(a1?.ok && a1.value.isCached).toBe(true);
    expect(f.transport.calls).toHaveLength(1);
  });

  it('a_failed_range_fetch_still_answers_from_the_cache', async () => {
    const f = fixture();
    f.transport.ok('from=', historyBody([['2024-03-04', 'EUR', 0.92]]));
    await f.service.conversions('usd', 'eur', [DAY - DAY_MS]);
    f.transport.replies.clear();
    const far = DAY + 30 * DAY_MS;
    const results = await f.service.conversions('usd', 'eur', [DAY - DAY_MS, far]);
    expect(results.get(DAY - DAY_MS)?.ok).toBe(true);
    expect(results.get(far)?.ok).toBe(false);
  });

  it('bitcoin_history_closes_convert_btc_on_a_day', async () => {
    const f = fixture();
    const daySec = DAY / 1_000;
    f.transport.ok(
      'bitstamp.net',
      bitstamp([
        [daySec - 86_400, 60_000],
        [daySec, 62_000],
      ]),
    );
    const usd = await f.service.conversion('btc', 'usd', T0);
    expect(usd).toEqual({
      ok: true,
      value: { rate: 62_000, observationMs: DAY, isCached: false },
    });
    const back = await f.service.conversion('usd', 'btc', T0);
    expect(back.ok && back.value.rate).toBeCloseTo(1 / 62_000, 12);
    expect(f.transport.calls).toHaveLength(1);

    const threeDaysLater = await f.service.conversion('btc', 'usd', DAY + 3 * DAY_MS);
    expect(threeDaysLater.ok && threeDaysLater.value.rate).toBe(62_000);
    const tooFar = await f.service.conversion('btc', 'usd', DAY + 9 * DAY_MS);
    expect(tooFar.ok).toBe(false);
  });

  it('bitcoin_history_pages_back_when_a_batch_is_full', async () => {
    const f = fixture();
    const rows: Array<[number, number]> = Array.from({ length: BITSTAMP_BATCH }, (_, i) => [
      1_000_000 + i * 86_400,
      100 + i,
    ]);
    f.transport.ok('end=1709649000', bitstamp(rows));
    f.transport.ok('end=999999', bitstamp([[900_000, 50]]));
    const history = await f.service.refreshBitcoin(false);
    expect(history.ok).toBe(true);
    if (history.ok) {
      expect(history.value).toHaveLength(BITSTAMP_BATCH + 1);
      expect(history.value[0]).toEqual({ dateMs: 900_000_000, close: 50 });
    }
    expect(f.transport.calls).toHaveLength(2);
  });

  it('a_failed_bitcoin_refresh_serves_the_old_history', async () => {
    const f = fixture();
    f.transport.ok('bitstamp.net', bitstamp([[DAY / 1_000, 62_000]]));
    await f.service.conversion('btc', 'usd', DAY);
    f.advance(13 * 60 * 60 * 1_000);
    f.transport.replies.clear();
    const rate = await f.service.conversion('btc', 'usd', DAY + 3_600_000);
    expect(rate.ok && rate.value.rate).toBe(62_000);

    const fresh = fixture();
    fresh.transport.on('bitstamp.net', { ok: false, error: { kind: 'fatal', message: 'down' } });
    expect((await fresh.service.conversion('btc', 'usd', DAY)).ok).toBe(false);

    const empty = fixture();
    empty.transport.ok('bitstamp.net', bitstamp([]));
    expect(await empty.service.conversion('btc', 'usd', DAY)).toEqual({
      ok: false,
      error: { kind: 'empty_bitcoin_history' },
    });
  });

  it('the_current_bitcoin_price_comes_from_the_spot_source_and_is_briefly_cached', async () => {
    const f = fixture();
    const first = await f.service.conversion('btc', 'usd');
    expect(first.ok && first.value.rate).toBe(50_000);
    f.setSpot(60_000);
    f.advance(30_000);
    expect(await f.service.currentRate('btc', 'usd')).toBe(50_000);
    f.advance(40_000);
    expect(await f.service.currentRate('btc', 'usd')).toBe(60_000);
    expect(f.transport.calls).toEqual([]);

    f.transport.ok('quotes=EUR', currentBody());
    f.advance(120_000);
    const euro = await f.service.conversion('btc', 'eur');
    expect(euro.ok && euro.value.rate).toBe(30_000);
  });

  it('caches_survive_a_restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-fx-rates-'));
    try {
      const f = fixture(dir);
      f.transport.ok('quotes=EUR', currentBody());
      await f.service.conversion('usd', 'eur');
      f.transport.ok('&from=2024-02-27', historyBody([['2024-03-05', 'EUR', 0.93]]));
      await f.service.conversion('usd', 'eur', DAY);

      const again = fixture(dir);
      const current = await again.service.conversion('usd', 'eur');
      expect(current.ok && current.value.rate).toBe(0.5);
      const historical = await again.service.conversion('usd', 'eur', DAY);
      expect(historical).toEqual({
        ok: true,
        value: { rate: 0.93, observationMs: DAY, isCached: true },
      });
      expect(again.transport.calls).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bitstamp_rows_with_bad_numbers_are_dropped', () => {
    const body =
      '{"data":{"ohlc":[{"timestamp":"86400","close":"10.5"},{"timestamp":"x","close":"1"},{"timestamp":"172800","close":"-3"},{"timestamp":"259200","close":"0"}]}}';
    expect(parseBitstamp(body)).toEqual({
      ok: true,
      value: [{ dateMs: 86_400_000, close: 10.5 }],
    });
    expect(parseBitstamp('nope')).toEqual({
      ok: false,
      error: { kind: 'invalid_response', provider: 'Bitstamp' },
    });
    const merged: DailyClose[] = mergeCloses(
      [
        { dateMs: 1, close: 1 },
        { dateMs: 2, close: 2 },
      ],
      [
        { dateMs: 2, close: 9 },
        { dateMs: 0, close: 0.5 },
      ],
    );
    expect(merged.map((c) => c.close)).toEqual([0.5, 1, 9]);
  });

  it('values a EUR portfolio holding a USD-quoted asset across weekdays, weekends, and holidays', async () => {
    const f = fixture();
    // Friday 2024-03-01 has EUR=0.90; Saturday 02, Sunday 03, and holiday Monday 04 have no ECB fix;
    // Tuesday 05 has EUR=0.92.
    f.transport.ok('quotes=EUR', currentBody());
    f.transport.ok(
      'from=2024-02-23&to=2024-03-05',
      historyBody([
        ['2024-03-01', 'EUR', 0.9],
        ['2024-03-05', 'EUR', 0.92],
      ]),
    );

    const fri = Date.UTC(2024, 2, 1);
    const sat = Date.UTC(2024, 2, 2);
    const sun = Date.UTC(2024, 2, 3);
    const holidayMon = Date.UTC(2024, 2, 4);
    const tue = Date.UTC(2024, 2, 5);

    await f.service.ensureCurrent();
    await f.service.ensureRange(fri, tue);

    // Every day (weekday, Saturday, Sunday, holiday Monday, Tuesday) resolves cleanly.
    expect(f.service.rate('usd', 'eur', fri)).toBe(0.9);
    expect(f.service.rate('usd', 'eur', sat)).toBe(0.9);
    expect(f.service.rate('usd', 'eur', sun)).toBe(0.9);
    expect(f.service.rate('usd', 'eur', holidayMon)).toBe(0.9);
    expect(f.service.rate('usd', 'eur', tue)).toBe(0.92);

    // Value a EUR portfolio holding 2 BTC quoted in USD at $50,000 (current EUR/USD = 0.5 → €50,000).
    const portfolio: Portfolio = {
      id: 'p-eur',
      revision: 1,
      name: 'Euro Vault',
      baseCurrency: 'eur',
      archived: false,
      holdingsSort: 'current_value',
      createdAt: fri,
      updatedAt: fri,
    };
    const tx: PortfolioTransaction = {
      id: 'tx-1',
      revision: 1,
      portfolioId: portfolio.id,
      type: 'buy',
      asset: {
        market: { source: 'binance', symbol: 'BTCUSDT' },
        symbol: 'BTC/USDT',
        name: 'Bitcoin',
        quoteCurrency: 'usd',
      },
      quantity: 2,
      price: 40_000,
      priceCurrency: 'usd',
      fee: 0,
      feeCurrency: 'usd',
      time: fri,
      source: 'manual',
      createdAt: fri,
      updatedAt: fri,
    };
    const quotes = [
      {
        market: { source: 'binance' as const, symbol: 'BTCUSDT' },
        last: 50_000,
        freshness: 'live' as const,
      },
    ];
    const valued = valueSelection(
      [tx],
      new Set([portfolio.id]),
      quotes,
      'eur',
      'current_value',
      f.service,
      T0,
    );
    expect(valued?.ok).toBe(true);
    if (valued?.ok) {
      expect(valued.value.holdings).toHaveLength(1);
      // 2 BTC * $50,000 * 0.92 EUR/USD (2024-03-05 rate) = €92,000.
      expect(valued.value.holdings[0]?.value).toBeCloseTo(92_000, 6);
    }

    // Also verify daily USD candle conversion on weekend/holiday days produces valid EUR closes.
    const dailyCandles: Candle[] = [fri, sat, sun, holidayMon, tue].map((openTime: EpochMs) => ({
      openTime,
      closeTime: openTime + DAY_MS - 1,
      open: 100,
      high: 100,
      low: 100,
      close: 100,
      volume: 1,
    }));
    const eurCloses = dailyCandles.map((c) => {
      const rate = f.service.rate('usd', 'eur', c.openTime);
      return rate !== undefined ? c.close * rate : undefined;
    });
    expect(eurCloses).toEqual([90, 90, 90, 90, 92]);
  });
});
