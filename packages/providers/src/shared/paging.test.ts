// Ported from DegenView src/service/market/paging.rs (GPL-3.0-only).
import { type FoldPlan, shapeAnswer } from '@md/core/market/bucket';
import { parseTimeframe } from '@md/core/market/timeframe';
import type { Candle } from '@md/protocol/base';
import { describe, expect, it } from 'vitest';
import { otherError, type ProviderResult } from '../provider/index.ts';
import { planForSource } from './candles.ts';
import { ManualClock } from './clock.ts';
import { type PagingConfig, pageBack, pageRangeParallel, requestedCandles } from './paging.ts';

const PAGING: PagingConfig = {
  page: 300,
  maxCandles: 36_000,
  pauseMs: 0,
};

function candle(openTime: number): Candle {
  return {
    openTime,
    closeTime: openTime + 59,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volume: 1,
  };
}

/** A market with one candle per 60 ms from 0 to `last`, answering as an exchange's history does. */
function history(
  last: number,
): (after: number, wanted: number) => Promise<ProviderResult<Candle[]>> {
  return async (after, wanted) => {
    const newestFirst: Candle[] = [];
    for (let index = Math.floor(last / 60); index >= 0; index -= 1) {
      const openTime = index * 60;
      if (openTime < after) {
        newestFirst.push(candle(openTime));
        if (newestFirst.length >= wanted) break;
      }
    }
    newestFirst.reverse();
    return { ok: true, value: newestFirst };
  };
}

const MINUTE = 60_000;

/** `count` one-minute candles of volume 1 that end at `endMs`, oldest first. */
function minutesEnding(endMs: number, count: number): Candle[] {
  const out: Candle[] = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    const openTime = endMs - (index + 1) * MINUTE;
    out.push({
      ...candle(openTime),
      closeTime: openTime + MINUTE - 1,
    });
  }
  return out;
}

/** Noon UTC on 2026-11-16. */
const NOON = 1_794_830_400_000;

function okxPlan(text: string): FoldPlan {
  const tf = parseTimeframe(text);
  if (!tf.ok) throw new Error(`bad timeframe ${text}`);
  const planned = planForSource('okx', tf.value);
  if (!planned.ok) throw new Error(planned.error.message);
  return planned.value;
}

describe('paging (ported from service/market/paging.rs)', () => {
  it('pages_back_until_it_has_what_was_asked', async () => {
    const res = await pageBack(
      PAGING,
      { startMs: 0, endMs: 700 * 60, requested: 650 },
      history(699 * 60),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const candles = res.value;
    expect(candles).toHaveLength(650);
    expect(candles[0]?.openTime).toBe(50 * 60);
    expect(candles.at(-1)?.openTime).toBe(699 * 60);
    for (let i = 1; i < candles.length; i += 1) {
      expect(candles[i - 1]?.openTime).toBeLessThan(candles[i]?.openTime ?? -1);
    }
  });

  it('a_short_page_is_the_start_of_history', async () => {
    const res = await pageBack(
      PAGING,
      { startMs: 0, endMs: 1_000 * 60, requested: 900 },
      history(99 * 60),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value).toHaveLength(100);
    expect(res.value[0]?.openTime).toBe(0);
  });

  it('nothing_before_the_start_is_kept_or_asked_for', async () => {
    const asked: number[] = [];
    const inner = history(699 * 60);
    const res = await pageBack(
      PAGING,
      { startMs: 300 * 60, endMs: 700 * 60, requested: 1_000 },
      async (after, wanted) => {
        asked.push(after);
        return inner(after, wanted);
      },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value[0]?.openTime).toBe(300 * 60);
    expect(res.value).toHaveLength(400);
    expect(asked).toEqual([700 * 60, 400 * 60]);
  });

  it('a_failed_page_is_the_answer', async () => {
    const res = await pageBack(PAGING, { startMs: 0, endMs: 600, requested: 10 }, async () => ({
      ok: false,
      error: otherError('okx', 'down'),
    }));
    expect(res).toEqual({ ok: false, error: otherError('okx', 'down') });
  });

  it('a_request_is_capped_at_what_the_paging_reaches', () => {
    expect(requestedCandles(PAGING, okxPlan('79m'), 500)).toBe(PAGING.maxCandles);
    expect(requestedCandles(PAGING, okxPlan('1h'), 500)).toBe(500);
    expect(requestedCandles(PAGING, okxPlan('22m'), 500)).toBe(501 * 22);
  });

  it('an_answer_cut_by_the_paging_cap_loses_its_first_fragment', () => {
    // 500 candles of 79 minutes is 39,579 one-minute candles; paging reaches 36,000. The
    // oldest of them, at 12:00, is nine minutes into a bucket that began at 11:51.
    const plan = okxPlan('79m');
    const candles = minutesEnding(NOON, PAGING.maxCandles);
    const shown = shapeAnswer(plan, candles, requestedCandles(PAGING, plan, 500), 500);
    expect(shown[0]?.volume).toBe(79);
    // The last bucket of each day (18 minutes) and the one forming at noon are short by design.
    expect(shown.every((c) => c.volume <= 79)).toBe(true);
  });

  it('a_market_that_began_inside_the_cap_keeps_its_first_candle_as_it_is', () => {
    const plan = okxPlan('79m');
    // Listed at 12:00 with a thousand minutes of history: the first bucket is genuinely short.
    const candles = minutesEnding(NOON + 1_000 * MINUTE, 1_000);
    const shown = shapeAnswer(plan, candles, requestedCandles(PAGING, plan, 500), 500);
    expect(shown[0]?.volume).toBeLessThan(79);
  });
});

describe('paging pauses, maxPages, empty pages and parallel windows', () => {
  it('pauses between pages using the injected clock and stops on maxPages or empty page', async () => {
    const clock = new ManualClock(0);
    const callTimes: number[] = [];
    const inner = history(1_000 * 60);
    const paused: PagingConfig = { page: 100, maxCandles: 1_000, maxPages: 3, pauseMs: 100 };

    const pending = pageBack(
      paused,
      { startMs: 0, endMs: 1_001 * 60, requested: 500, clock },
      async (after, wanted) => {
        callTimes.push(clock.now());
        return inner(after, wanted);
      },
    );
    await clock.advance(200);
    const res = await pending;
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toHaveLength(300);
    }
    expect(callTimes).toEqual([0, 100, 200]);

    // Empty page ends paging immediately.
    let emptyCalls = 0;
    const emptyRes = await pageBack(
      PAGING,
      { startMs: 0, endMs: 10_000, requested: 100, clock },
      async () => {
        emptyCalls += 1;
        return { ok: true, value: [] };
      },
    );
    expect(emptyRes).toEqual({ ok: true, value: [] });
    expect(emptyCalls).toBe(1);
  });

  it('pages fixed-width windows in parallel up to parallelRequests, deduplicating and truncating', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const clock = new ManualClock(0);

    const pending = pageRangeParallel(
      {
        startMs: 0,
        endMs: 100 * 60,
        requested: 85,
        stepMs: 60,
        pageSize: 10,
        parallelRequests: 3,
      },
      async (from, to) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await clock.sleep(10);
        inFlight -= 1;
        const bars: Candle[] = [];
        for (let t = from; t <= to; t += 60) {
          bars.push(candle(t));
        }
        return { ok: true, value: bars };
      },
    );

    await clock.advance(100);
    const res = await pending;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(peakInFlight).toBe(3);
    expect(res.value).toHaveLength(85);
    expect(res.value[0]?.openTime).toBe(15 * 60);
    expect(res.value.at(-1)?.openTime).toBe(99 * 60);
  });

  it('rejects on AbortSignal during paging', async () => {
    const controller = new AbortController();
    const reason = new Error('stop paging');
    controller.abort(reason);
    await expect(
      pageBack(
        PAGING,
        { startMs: 0, endMs: 1_000, requested: 10, signal: controller.signal },
        history(999),
      ),
    ).rejects.toBe(reason);
  });
});
