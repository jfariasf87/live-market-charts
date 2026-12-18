// Ported from DegenView src/model/paper/ticket.rs (GPL-3.0-only).
import { PaperOrderRequest, type PaperOrderSide, type PaperOrderType } from '@md/protocol/paper';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createChartInstrument, type PaperInstrument } from '../types/index.ts';
import {
  baseSymbol,
  createTicketDraft,
  decimalText,
  isAligned,
  openTicketDraft,
  parseDecimal,
  quantityForFundsFraction,
  roundedDown,
  roundedToIncrement,
  roundedToTick,
  type TicketDraft,
  ticketEstimatedFee,
  ticketExceedsFunds,
  ticketIssues,
  ticketLimitPrice,
  ticketMarketPrice,
  ticketNotional,
  ticketReducibleQuantity,
  ticketRequiredMargin,
  ticketShortfall,
  ticketStopPrice,
  ticketValuationPrice,
  toEngineRequest,
  toProtocolRequest,
  usesLimitPrice,
  usesStopPrice,
} from './index.ts';

function btc(): PaperInstrument {
  return {
    ...createChartInstrument('BTCUSDT', 'BTC/USDT', 'binance'),
    tickSize: 0.01,
    minimumQuantity: 0.001,
    quantityIncrement: 0.001,
  };
}

function draft(): TicketDraft {
  return {
    ...createTicketDraft(btc()),
    bid: 99.0,
    ask: 101.0,
    last: 100.0,
    availableFunds: 10_000.0,
  };
}

describe('paper/ticket (ported from DegenView model/paper/ticket.rs)', () => {
  it('a_pending_ticket_from_a_chart_click_has_no_price_complaint', () => {
    // The chart's own instrument: the default crypto tick of 0.00000001, and a clicked price
    // that is any float. The prefilled prices are rounded onto the tick and must validate.
    const instrument = createChartInstrument('BTCUSDT', 'BTC/USDT', 'binance');
    const clicks = [83_105.123_456_789, 118_150.99, 83_105.0, 0.000_012_345_678_9];
    const combos: readonly (readonly [PaperOrderSide, PaperOrderType])[] = [
      ['sell', 'limit'],
      ['buy', 'stop'],
      ['buy', 'limit'],
      ['sell', 'stop'],
    ];
    for (const clicked of clicks) {
      for (const [side, type] of combos) {
        const ticket: TicketDraft = {
          ...openTicketDraft(instrument, clicked, side),
          type,
          quantityText: '0.5',
        };
        const issues = ticketIssues(ticket);
        expect(
          issues.limitPrice === undefined && issues.stopPrice === undefined,
          `${clicked} ${side} ${type}: ${JSON.stringify(issues)}`,
        ).toBe(true);
      }
    }
  });

  it('an_opening_ticket_starts_on_its_side_at_the_tick_rounded_price', () => {
    const sell = openTicketDraft(btc(), 118_150.994, 'sell');
    expect(sell.side).toBe('sell');
    expect(ticketLimitPrice(sell)).toBe(118_150.99);
    expect(ticketStopPrice(sell)).toBe(118_150.99);
    const buyStop = openTicketDraft(btc(), 120.0, 'buy');
    expect(ticketStopPrice(buyStop)).toBe(120.0);
    // Opening is not submitting: the quantity is the instrument's default and nothing else
    // about the draft is decided for the user.
    expect(buyStop.timeInForce).toBe('good_til_canceled');
  });

  it('typed_numbers_read_in_either_convention', () => {
    const cases: readonly (readonly [string, boolean, number | undefined])[] = [
      ['1.5', false, 1.5],
      ['1,5', false, 1.5],
      ['.5', false, 0.5],
      [',5', false, 0.5],
      ['1,234', false, 1234.0],
      ['1,234', true, 1.234],
      ['1.234', true, 1234.0],
      ['1.234', false, 1.234],
      ['0,500', false, 0.5],
      ['0.500', true, 0.5],
      ['1,234.56', false, 1234.56],
      ['1.234,56', true, 1234.56],
      ['1 234,5', false, 1234.5],
      ["1'234.5", false, 1234.5],
      ['1,234,567', false, 1_234_567.0],
      ['-2', false, -2.0],
      ['-.5', false, -0.5],
      ['', false, undefined],
      ['  ', false, undefined],
      ['abc', false, undefined],
      ['1.2.3', true, 123.0],
      ['1e5', false, undefined],
      ['-', false, undefined],
      ['.', false, undefined],
    ];
    for (const [text, comma, expected] of cases) {
      expect(parseDecimal(text, comma), `${JSON.stringify(text)} comma=${comma}`).toBe(expected);
    }
  });

  it('field_text_reads_back_unchanged', () => {
    for (const value of [0.001, 1.5, 1234.567, 0.1 + 0.2, 100.0, 0.000_000_01]) {
      for (const comma of [false, true]) {
        const text = decimalText(value, comma);
        expect(text.includes('e'), text).toBe(false);
        expect(parseDecimal(text, comma), `${text} comma=${comma}`).toBe(value);
      }
    }
    expect(decimalText(1.5, true)).toBe('1,5');
  });

  it('increments_round_down_without_float_noise', () => {
    expect(isAligned(0.3, 0.1)).toBe(true);
    expect(isAligned(0.007, 0.001)).toBe(true);
    expect(isAligned(0.0005, 0.001)).toBe(false);
    expect(isAligned(5.0, 0.0)).toBe(true);
    // Prices far larger than their tick: the float noise of the quotient is not a fraction.
    for (const p of [83_105.43, 118_150.99, 67_432.19, 99_999.999_999_99]) {
      expect(isAligned(p, 0.000_000_01), `${p}`).toBe(true);
    }
    expect(isAligned(83_105.000_000_001, 0.000_000_01)).toBe(false);
    expect(isAligned(100.5, 0.5)).toBe(true);
    expect(isAligned(100.25, 0.5)).toBe(false);
    expect(isAligned(5.0, 1.0)).toBe(true);
    expect(isAligned(5.5, 1.0)).toBe(false);
    expect(isAligned(118_150.99, 0.01)).toBe(true);
    expect(isAligned(118_150.995, 0.01)).toBe(false);
    expect(isAligned(Number.NaN, 0.01)).toBe(false);
    expect(roundedDown(0.3, 0.1)).toBe(0.3);
    expect(roundedDown(1.2345, 0.001)).toBe(1.234);
    expect(roundedDown(7.9, 1.0)).toBe(7.0);
    expect(roundedDown(1.234, 0.0)).toBe(1.234);
    // Worked in exact decimals: a value on the grid stays, however its quotient comes out.
    expect(roundedDown(4.35, 0.01)).toBe(4.35);
    expect(roundedDown(0.57, 0.01)).toBe(0.57);
    expect(roundedDown(0.579, 0.01)).toBe(0.57);
    expect(roundedDown(8.2, 0.1)).toBe(8.2);
    expect(roundedDown(0.1 + 0.2, 0.1)).toBe(0.3);
    // A tie to the nearest tick goes away from zero, judged on the decimal value: these are
    // stored a hair under their ties, and dividing the doubles rounded them down.
    expect(roundedToIncrement(1.005, 0.01)).toBe(1.01);
    expect(roundedToIncrement(0.285, 0.01)).toBe(0.29);
    expect(roundedToIncrement(0.125, 0.01)).toBe(0.13);
    expect(roundedToIncrement(97_250.575, 0.01)).toBe(97_250.58);
    expect(roundedToIncrement(0.624, 0.25)).toBe(0.5);
    expect(roundedToIncrement(0.625, 0.25)).toBe(0.75);
    expect(roundedToIncrement(1.234, 0.0)).toBe(1.234);
    expect(roundedToTick(100.004, btc())).toBe(100.0);
    expect(roundedToTick(100.006, btc())).toBe(100.01);
  });

  it('the_base_symbol_comes_from_the_pair', () => {
    expect(baseSymbol(btc())).toBe('BTC');
    const stock = createChartInstrument('aapl', 'Apple', 'alpaca');
    expect(baseSymbol(stock)).toBe('AAPL');
    expect(baseSymbol({ ...stock, name: '/X' }), 'an empty base falls back').toBe('AAPL');
  });

  it('a_fresh_ticket_starts_sensibly', () => {
    const stock = createChartInstrument('AAPL', 'AAPL', 'alpaca');
    const ticket = openTicketDraft(stock, 189.499, 'sell');
    expect(ticket.quantityText, 'whole-unit instruments start at one').toBe('1');
    expect(ticket.side).toBe('sell');
    const crypto = openTicketDraft(btc(), 100.004, 'buy');
    expect(crypto.quantityText, 'a fractional default of 1 would be a full coin').toBe('');
    expect(crypto.limitPriceText).toBe('100');
    expect(crypto.stopPriceText).toBe('100');
    expect(openTicketDraft(btc(), undefined, 'buy').limitPriceText).toBe('');
  });

  it('market_orders_value_at_the_side_they_trade', () => {
    let ticket: TicketDraft = { ...draft(), quantityText: '2' };
    expect(ticketMarketPrice(ticket), 'buy at the ask').toBe(101.0);
    ticket = { ...ticket, side: 'sell' };
    expect(ticketMarketPrice(ticket), 'sell at the bid').toBe(99.0);
    ticket = { ...ticket, bid: undefined, ask: undefined };
    expect(ticketMarketPrice(ticket), 'last when there is no book').toBe(100.0);
  });

  it('limits_and_stops_value_at_their_own_price', () => {
    let ticket: TicketDraft = {
      ...draft(),
      quantityText: '2',
      type: 'limit',
      limitPriceText: '95',
    };
    expect(ticketValuationPrice(ticket)).toBe(95.0);
    expect(ticketNotional(ticket)).toBe(190.0);
    ticket = { ...ticket, type: 'stop', stopPriceText: '110' };
    expect(ticketValuationPrice(ticket)).toBe(110.0);
    ticket = { ...ticket, type: 'stop_limit' };
    expect(usesLimitPrice(ticket.type) && usesStopPrice(ticket.type)).toBe(true);
    expect(ticketValuationPrice(ticket), 'stop-limit values at the limit').toBe(95.0);
  });

  it('margin_is_charged_only_for_added_exposure', () => {
    let ticket: TicketDraft = { ...draft(), quantityText: '10', leverage: 5.0 };
    expect(ticketRequiredMargin(ticket)).toBe((10.0 * 101.0) / 5.0);
    ticket = { ...ticket, side: 'sell', existingSignedQuantity: 4.0 };
    expect(ticketReducibleQuantity(ticket)).toBe(4.0);
    expect(ticketRequiredMargin(ticket)).toBe((6.0 * 99.0) / 5.0);
    ticket = { ...ticket, quantityText: '3' };
    expect(ticketRequiredMargin(ticket), 'a pure reduction needs no margin').toBe(0.0);
    ticket = { ...ticket, side: 'buy' };
    expect(ticketReducibleQuantity(ticket), 'buying adds to a long').toBe(0.0);
    ticket = { ...ticket, leverage: 0.2 };
    expect(ticketRequiredMargin(ticket), 'leverage never goes below 1').toBe(3.0 * 101.0);
  });

  it('fees_follow_the_commission_setting', () => {
    let ticket: TicketDraft = { ...draft(), quantityText: '2' };
    expect(ticketEstimatedFee(ticket)).toBeUndefined();
    ticket = { ...ticket, commission: { kind: 'fixed_per_order', value: 1.5 } };
    expect(ticketEstimatedFee(ticket)).toBe(1.5);
    ticket = { ...ticket, commission: { kind: 'percentage', value: 0.1 } };
    expect(Math.abs((ticketEstimatedFee(ticket) ?? 0) - 0.202)).toBeLessThan(1e-9);
    ticket = { ...ticket, commission: { kind: 'per_contract', value: 0.5 } };
    expect(ticketEstimatedFee(ticket)).toBe(1.0);
  });

  it('running_out_of_funds_blocks_the_ticket_and_names_the_shortfall', () => {
    let ticket: TicketDraft = { ...draft(), quantityText: '1' };
    expect(ticketExceedsFunds(ticket)).toBe(false);
    expect(ticketShortfall(ticket)).toBeUndefined();
    ticket = { ...ticket, availableFunds: 60.0 };
    expect(ticketExceedsFunds(ticket)).toBe(true);
    expect(ticketShortfall(ticket)).toBe(41.0);
    ticket = { ...ticket, availableFunds: undefined };
    expect(ticketExceedsFunds(ticket), 'unknown funds never block').toBe(false);
  });

  it('an_empty_ticket_is_missing_not_wrong', () => {
    const ticket = draft();
    expect(ticketIssues(ticket)).toEqual({});
    expect(ticketIssues({ ...ticket, type: 'stop_limit' })).toEqual({});
  });

  it('quantities_are_checked_against_the_instrument', () => {
    const base = draft();
    const cases: readonly (readonly [string, string | undefined])[] = [
      ['abc', 'Enter a number.'],
      ['0', 'Must be greater than zero.'],
      ['-1', 'Must be greater than zero.'],
      ['0.0005', 'Minimum is 0.001.'],
      ['0.0015', 'Must be a multiple of 0.001.'],
      ['0.002', undefined],
      ['1,5', undefined],
    ];
    for (const [text, issue] of cases) {
      expect(ticketIssues({ ...base, quantityText: text }).quantity, text).toBe(issue);
    }
  });

  it('prices_must_sit_on_a_tick', () => {
    let ticket: TicketDraft = {
      ...draft(),
      quantityText: '1',
      type: 'limit',
      limitPriceText: '99.999',
    };
    expect(ticketIssues(ticket).limitPrice).toBe('Must be a multiple of 0.01.');
    ticket = { ...ticket, limitPriceText: '99.99' };
    expect(ticketIssues(ticket)).toEqual({});
    ticket = { ...ticket, limitPriceText: 'x' };
    expect(ticketIssues(ticket).limitPrice).toBe('Enter a number.');
    ticket = { ...ticket, type: 'market' };
    expect(ticketIssues(ticket), 'a hidden price field is never an issue').toEqual({});
  });

  it('protection_sits_on_the_right_side_of_the_entry', () => {
    let ticket: TicketDraft = {
      ...draft(),
      quantityText: '1',
      takeProfitText: '100',
      stopLossText: '110',
    };
    let issues = ticketIssues(ticket);
    expect(issues.takeProfit).toBe('Must be above 101.');
    expect(issues.stopLoss).toBe('Must be below 101.');
    ticket = { ...ticket, takeProfitText: '120', stopLossText: '95' };
    expect(ticketIssues(ticket)).toEqual({});
    ticket = { ...ticket, side: 'sell' };
    issues = ticketIssues(ticket);
    expect(issues.takeProfit).toBe('Must be below 99.');
    expect(issues.stopLoss).toBe('Must be above 99.');
  });

  it('funds_shortcuts_round_down_and_respect_the_minimum', () => {
    let ticket = draft();
    expect(quantityForFundsFraction(ticket, 0.5)).toBe(49.504);
    expect(quantityForFundsFraction(ticket, 2.0), 'capped at all funds').toBe(99.009);
    expect(quantityForFundsFraction(ticket, 0.0)).toBeUndefined();
    ticket = { ...ticket, leverage: 2.0 };
    expect(quantityForFundsFraction(ticket, 1.0)).toBe(198.019);
    ticket = { ...ticket, availableFunds: 0.0 };
    expect(quantityForFundsFraction(ticket, 1.0)).toBeUndefined();
    ticket = { ...ticket, availableFunds: 0.05 };
    expect(quantityForFundsFraction(ticket, 1.0), 'below the minimum size').toBeUndefined();
    ticket = { ...ticket, availableFunds: undefined };
    expect(quantityForFundsFraction(ticket, 1.0)).toBeUndefined();
  });

  it('the_request_carries_only_the_prices_the_type_uses', () => {
    let ticket: TicketDraft = {
      ...draft(),
      quantityText: '0.5',
      limitPriceText: '95',
      stopPriceText: '90',
      takeProfitText: '120',
    };
    const marketReq = toEngineRequest(ticket, '7');
    expect(marketReq).toBeDefined();
    expect(marketReq?.accountId).toBe('7');
    expect(marketReq?.quantity).toBe(0.5);
    expect([marketReq?.limitPrice, marketReq?.stopPrice]).toEqual([undefined, undefined]);
    expect(marketReq?.takeProfit).toBe(120.0);
    const protoMarket = toProtocolRequest(ticket);
    expect(protoMarket).toBeDefined();
    expect(PaperOrderRequest.parse(protoMarket)).toEqual(protoMarket);

    ticket = { ...ticket, type: 'stop_limit' };
    const stopLimitReq = toEngineRequest(ticket, '7');
    expect([stopLimitReq?.limitPrice, stopLimitReq?.stopPrice]).toEqual([95.0, 90.0]);
    const protoStopLimit = toProtocolRequest(ticket);
    expect(protoStopLimit).toBeDefined();
    expect(PaperOrderRequest.parse(protoStopLimit)).toEqual(protoStopLimit);

    ticket = { ...ticket, quantityText: '' };
    expect(toEngineRequest(ticket, '7')).toBeUndefined();
    expect(toProtocolRequest(ticket)).toBeUndefined();
  });

  // MARK: Properties (fast-check)

  it('property: decimalText round-trips through parseDecimal without scientific notation', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        (raw, commaLocale) => {
          const value = Object.is(raw, -0) ? 0 : raw;
          const text = decimalText(value, commaLocale);
          expect(text.includes('e') || text.includes('E')).toBe(false);
          expect(parseDecimal(text, commaLocale)).toBe(value);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('property: roundedToIncrement and roundedDown always align to the increment', () => {
    const incrementArb = fc.constantFrom(1, 0.5, 0.25, 0.1, 0.01, 0.001, 0.000_000_01);
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        incrementArb,
        (value, increment) => {
          const nearest = roundedToIncrement(value, increment);
          const down = roundedDown(value, increment);
          expect(isAligned(nearest, increment)).toBe(true);
          expect(isAligned(down, increment)).toBe(true);
          expect(down).toBeLessThanOrEqual(value + 1e-9);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('property: quantityForFundsFraction always fits available funds and instrument rules', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 10, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1, max: 50_000, noNaN: true, noDefaultInfinity: true }),
        (funds, fraction, leverage, price) => {
          const ticket: TicketDraft = {
            ...createTicketDraft(btc()),
            ask: price,
            last: price,
            availableFunds: funds,
            leverage,
          };
          const qty = quantityForFundsFraction(ticket, fraction);
          if (qty === undefined) {
            return;
          }
          expect(qty).toBeGreaterThanOrEqual(ticket.instrument.minimumQuantity);
          expect(isAligned(qty, ticket.instrument.quantityIncrement)).toBe(true);
          const margin = ticketRequiredMargin({
            ...ticket,
            quantityText: decimalText(qty, false),
          });
          expect(margin).toBeDefined();
          if (margin !== undefined) {
            expect(margin).toBeLessThanOrEqual(funds + 1e-6);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
