// Ported from DegenView src/model/alert/draft/tests.rs (GPL-3.0-only).
import {
  type AlertCurrency,
  MAX_ALERT_WEBHOOKS,
  PriceAlertCreate as PriceAlertCreateSchema,
  PriceAlert as PriceAlertSchema,
} from '@md/protocol/alert';
import { describe, expect, it } from 'vitest';
import { conditionLevel, hydratePriceAlert, risesBy } from '../index.ts';
import { DEFAULT_PRICE_ALERT_MESSAGE, renderAlertMessage } from '../message/index.ts';
import {
  convertedPrice,
  type DraftMarketInfo,
  type DraftQuote,
  directionBlurb,
  directionTitle,
  isPercentDirection,
  PriceAlertDraft,
  targetOffsetLabel,
} from './index.ts';

function sampleMarket(): DraftMarketInfo {
  return {
    market: { source: 'binance', symbol: 'BTCUSDT' },
    symbol: 'BTC',
    name: 'Bitcoin',
  };
}

function emptyDraft(): PriceAlertDraft {
  return new PriceAlertDraft(sampleMarket());
}

function liveQuote(last: number): DraftQuote {
  return { last, freshness: 'live' };
}

describe('alert draft (draft/tests.rs)', () => {
  it('an_empty_sheet_cannot_be_saved', () => {
    const draft = emptyDraft();
    expect(draft.isNew() && !draft.canSave()).toBe(true);
    expect(draft.summary()).toBeUndefined();
    expect(draft.currentPrice()).toBeUndefined();
  });

  it('targets_parse_as_positive_finite_numbers', () => {
    const draft = emptyDraft();
    const cases: readonly (readonly [string, number | undefined])[] = [
      ['70000', 70_000.0],
      ['  0.5 ', 0.5],
      ['1e5', 100_000.0],
      ['0', undefined],
      ['-3', undefined],
      ['abc', undefined],
      ['', undefined],
      ['NaN', undefined],
      ['inf', undefined],
    ];
    for (const [text, expected] of cases) {
      draft.target = text;
      expect(draft.parsedTarget(), JSON.stringify(text)).toBe(expected);
    }
  });

  it('a_price_level_builds_a_crossing_condition_and_a_summary', () => {
    const draft = emptyDraft();
    draft.target = '70000';
    expect(draft.condition()).toEqual({ kind: 'crossing_up', level: 70_000.0 });
    expect(draft.summary()).toBe('BTC crosses above $70,000.00 · once');

    draft.direction = 'below';
    draft.frequency = 'every_time';
    expect(draft.summary()).toBe('BTC crosses below $70,000.00 · every time');

    draft.direction = 'crossing';
    expect(draft.condition()).toEqual({ kind: 'crossing', level: 70_000.0 });
    expect(draft.summary()).toBe('BTC crosses $70,000.00 · every time');
  });

  it('percentage_alerts_need_a_reference_price', () => {
    const draft = emptyDraft();
    draft.direction = 'rises';
    draft.percent = '10';
    expect(draft.canSave()).toBe(false);

    draft.setCurrentPrice(100.0);
    expect(draft.reference()).toBe(100.0);
    const cond = draft.condition();
    expect(cond).toBeDefined();
    if (cond !== undefined) {
      expect(Math.abs(conditionLevel(cond) - 110.0)).toBeLessThan(1e-9);
    }
    expect(draft.summary()).toBe('BTC rises 10% to $110.00 · once');

    // The reference is fixed when first seen; later prices do not move it.
    draft.setCurrentPrice(200.0);
    expect(draft.reference()).toBe(100.0);
    expect(draft.currentPrice()).toBe(200.0);

    draft.direction = 'falls';
    draft.percent = '25';
    const fallCond = draft.condition();
    expect(fallCond).toBeDefined();
    if (fallCond !== undefined) {
      expect(Math.abs(conditionLevel(fallCond) - 75.0)).toBeLessThan(1e-9);
    }
    expect(draft.summary()).toBe('BTC falls 25% to $75.00 · once');
  });

  it('a_saved_alert_reopens_exactly_as_it_was_made', () => {
    const saved = hydratePriceAlert({
      id: 'pa_7',
      revision: 2,
      market: { source: 'binance', symbol: 'BTCUSDT' },
      symbol: 'BTC',
      name: 'Bitcoin',
      condition: risesBy(5.0, 80.0),
      currency: 'eur',
      frequency: 'every_time',
      note: 'swing',
      delivery: { push: true, webhookIds: ['wh_3', 'wh_4'] },
      message: '{{ticker}} up',
      state: 'paused',
      createdAt: 7,
      updatedAt: 7,
    });
    const draft = new PriceAlertDraft(sampleMarket(), saved);
    expect(draft.isNew()).toBe(false);
    expect(draft.direction).toBe('rises');
    expect(draft.percent).toBe('5');
    expect(draft.reference()).toBe(80.0);
    expect(draft.currency()).toBe('eur');
    expect(draft.sendsToWebhooks).toBe(true);
    expect(draft.webhookIds).toEqual(['wh_3', 'wh_4']);

    const result = draft.result(99);
    expect(result).toBeDefined();
    if (result !== undefined) {
      expect(PriceAlertSchema.parse(result)).toEqual(result);
      expect(result.id).toBe(saved.id);
      expect(result.createdAt).toBe(7);
      expect(result.condition).toEqual(saved.condition);
      expect(result.note).toBe('swing');
      expect(result.state).toBe('active');
    }
  });

  it('webhooks_off_means_none_even_if_some_were_picked', () => {
    const draft = emptyDraft();
    draft.target = '100';
    draft.sendsToWebhooks = true;
    draft.webhookIds = ['wh_6'];
    draft.webhookMessage = '  hello  ';

    const on = draft.result(1, () => 'pa_1');
    expect(on?.delivery.webhookIds).toEqual(['wh_6']);
    expect(on?.message).toBe('  hello  ');

    draft.sendsToWebhooks = false;
    expect(draft.result(1, () => 'pa_2')?.delivery.webhookIds).toEqual([]);

    draft.sendsToWebhooks = true;
    draft.webhookMessage = '   ';
    expect(draft.result(1, () => 'pa_3')?.message).toBeUndefined();
  });

  it('quick_targets_sit_on_the_side_the_alert_watches', () => {
    const draft = emptyDraft();
    expect(draft.offsetOptions()).toEqual([]);

    draft.setCurrentPrice(1_000.0);
    const up = draft.offsetOptions();
    expect(up.map(targetOffsetLabel)).toEqual(['+1%', '+2%', '+5%', '+10%']);
    expect(up[0]?.targetText).toBe('1010.00');
    expect(up[3]?.targetText).toBe('1100.00');

    draft.direction = 'below';
    const down = draft.offsetOptions();
    expect(down[0] ? targetOffsetLabel(down[0]) : undefined).toBe('−1%');
    expect(down[0]?.targetText).toBe('990.00');

    // Every suggestion parses back as a usable target.
    draft.target = down[2]?.targetText ?? '';
    expect(Math.abs((draft.parsedTarget() ?? 0) - 950.0)).toBeLessThan(1e-9);
  });

  it('the_hint_warns_when_the_price_is_already_past_the_level', () => {
    const draft = emptyDraft();
    draft.setCurrentPrice(100.0);
    draft.target = '120';
    const neutral = draft.targetHint();
    expect(neutral).toEqual({
      tone: 'neutral',
      text: '+20.0% from the current price',
    });

    draft.target = '90';
    const aboveWarn = draft.targetHint();
    expect(aboveWarn?.tone).toBe('warning');
    expect(
      aboveWarn?.text.startsWith('−10.0% from now. The price is already above this level'),
    ).toBe(true);

    draft.direction = 'below';
    draft.target = '110';
    const belowWarn = draft.targetHint();
    expect(belowWarn?.tone).toBe('warning');
    expect(belowWarn?.text.includes('already below this level')).toBe(true);

    draft.target = '';
    expect(draft.targetHint()).toBeUndefined();

    draft.target = '90';
    draft.setCurrentPrice(undefined);
    draft.clearCurrentPrice();
    expect(draft.targetHint()).toBeUndefined();
  });

  it("writes the hint's percentage as Rust's {:.1} does", () => {
    const draft = emptyDraft();
    draft.setCurrentPrice(100.0);
    // Exactly +2.25%: a tie, which Rust rounds to the even digit and `toFixed` up.
    draft.target = '102.25';
    expect(draft.targetHint()?.text).toBe('+2.2% from the current price');
    draft.target = '102.75';
    expect(draft.targetHint()?.text).toBe('+2.8% from the current price');
  });

  it('changing_currency_drops_the_old_price_and_reference', () => {
    const draft = emptyDraft();
    draft.setCurrentPrice(100.0);
    draft.setCurrency('usd');
    expect(draft.currentPrice()).toBe(100.0);

    draft.setCurrency('eur');
    expect(draft.currentPrice()).toBeUndefined();
    expect(draft.reference()).toBeUndefined();
    expect(draft.needsFxRates()).toBe(true);

    draft.setCurrentPrice(92.0);
    expect(draft.reference()).toBe(92.0);
  });

  it('the_price_is_the_live_quote_in_the_chosen_currency', () => {
    const rates: Partial<Record<AlertCurrency, number>> = { eur: 0.9 };
    const quote = liveQuote(100.0);
    expect(convertedPrice(quote, 'usd', rates)).toBe(100.0);
    expect(convertedPrice(quote, 'eur', rates)).toBe(90.0);
    expect(convertedPrice(quote, 'gbp', rates)).toBeUndefined();

    const stale: DraftQuote = { ...quote, freshness: 'stale' };
    expect(convertedPrice(stale, 'usd', rates)).toBeUndefined();
    expect(convertedPrice(undefined, 'usd', rates)).toBeUndefined();
  });

  it('the_default_currency_is_the_assets_own_when_alertable', () => {
    const eur = new PriceAlertDraft(sampleMarket(), undefined, 'eur');
    expect(eur.currency()).toBe('eur');
    expect(emptyDraft().currency()).toBe('usd');
  });

  it('the_webhook_preview_renders_with_this_alerts_own_market', () => {
    const draft = emptyDraft();
    draft.setCurrentPrice(67_432.5);
    const ctx = draft.exampleContext(1_714_571_130_000);
    expect(renderAlertMessage(DEFAULT_PRICE_ALERT_MESSAGE, ctx)).toBe('BTCUSDT alert: 67432.5');
    expect(renderAlertMessage('{{exchange}} {{ticker}} {{interval}} {{time}} {{open}}', ctx)).toBe(
      'Binance BTCUSDT 1 2024-05-01T13:45:30Z {{open}}',
    );
  });

  it('directions_describe_themselves', () => {
    expect(isPercentDirection('rises') && !isPercentDirection('above')).toBe(true);
    expect(directionTitle('below')).toBe('Below');
    expect(directionTitle('crossing')).toBe('Crossing');
    expect(directionBlurb('falls').includes('drops by a percentage')).toBe(true);
  });

  it('validate rejects protocol-invalid falls >= 100% and duplicate or excessive webhooks', () => {
    const draft = emptyDraft();
    draft.direction = 'falls';
    draft.percent = '100';
    draft.setCurrentPrice(100);
    const fallRes = draft.validate();
    expect(fallRes.ok).toBe(false);
    if (!fallRes.ok) {
      expect(fallRes.issues.map((i) => i.kind)).toContain('percent_out_of_range');
    }

    const dup = emptyDraft();
    dup.target = '100';
    dup.sendsToWebhooks = true;
    dup.webhookIds = ['wh_1', 'wh_1'];
    const dupRes = dup.validate();
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) {
      expect(dupRes.issues.map((i) => i.kind)).toContain('duplicate_webhook');
    }

    const tooMany = emptyDraft();
    tooMany.target = '100';
    tooMany.sendsToWebhooks = true;
    tooMany.webhookIds = Array.from({ length: MAX_ALERT_WEBHOOKS + 1 }, (_, i) => `wh_${i}`);
    const manyRes = tooMany.validate();
    expect(manyRes.ok).toBe(false);
    if (!manyRes.ok) {
      expect(manyRes.issues.map((i) => i.kind)).toContain('too_many_webhooks');
    }

    const valid = emptyDraft();
    valid.target = '70000';
    const payload = valid.toCreatePayload();
    expect(payload).toBeDefined();
    expect(PriceAlertCreateSchema.parse(payload)).toEqual(payload);
  });

  it('reopens a tiny level in plain digits, never with an exponent', () => {
    const saved = hydratePriceAlert({
      id: 'pa_9',
      revision: 0,
      market: { source: 'binance', symbol: 'PEPEUSDT' },
      symbol: 'PEPE',
      condition: { kind: 'crossing_up', level: 0.000_000_12 },
      currency: 'usd',
      frequency: 'once',
      delivery: { push: true, webhookIds: [] },
      state: 'active',
      createdAt: 7,
      updatedAt: 7,
    });
    const draft = new PriceAlertDraft(sampleMarket(), saved);
    expect(draft.target).toBe('0.00000012');
    expect(draft.parsedTarget()).toBe(0.000_000_12);
  });

  it('reads no number from an empty field, a hex number or stray text', () => {
    const draft = emptyDraft();
    for (const text of ['', '   ', '0x10', 'Infinity', 'NaN', '12abc', '1,5', '-5', '0']) {
      draft.target = text;
      expect(draft.parsedTarget(), JSON.stringify(text)).toBeUndefined();
    }
  });
});
