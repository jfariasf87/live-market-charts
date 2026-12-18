// Tests of the paper markers' rules: where an order's marker sits (a stop-limit at its stop until it
// triggers, then at its limit), what each tag says, and that the account's settings choose whether
// positions and orders are drawn at all. The account states come from `@md/core/paper`'s engine.
import { computeAccountMetrics, createAccount, onQuote, placeOrder } from '@md/core/paper/engine';
import {
  createChartInstrument,
  createEmptyState,
  type PaperEngineState,
  toEngineOrderRequest,
  toProtocolAccountState,
} from '@md/core/paper/types';
import {
  PAPER_SETTINGS_DEFAULTS,
  type PaperAccountSettings,
  type PaperAccountState,
  type PaperOrderRequest,
} from '@md/protocol/paper';
import { describe, expect, it } from 'vitest';
import { paperLines } from './lines.ts';

const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;
const INSTRUMENT = createChartInstrument('BTCUSDT', 'BTCUSDT', 'binance');

/** An account in the engine, and what it does to it. */
function book(settings: Partial<PaperAccountSettings> = {}) {
  let next = 0;
  const context = {
    now: 1_700_000_000_000,
    nextId: () => {
      next += 1;
      return `id-${next}`;
    },
  };
  const made = createAccount(
    createEmptyState(),
    {
      currency: 'usd',
      initialBalance: 10_000,
      settings: { ...PAPER_SETTINGS_DEFAULTS, ...settings },
    },
    context,
  );
  if (!made.ok) throw new Error('no account');
  let state: PaperEngineState = made.state;
  const id = made.value;
  return {
    quote(last: number) {
      state = onQuote(state, BTC, last, context).state ?? state;
    },
    place(request: Omit<PaperOrderRequest, 'market' | 'timeInForce'>) {
      const placed = placeOrder(
        state,
        toEngineOrderRequest(
          id,
          { market: BTC, timeInForce: 'good_til_canceled', ...request },
          INSTRUMENT,
        ),
        context,
      );
      if (!placed.ok) throw new Error(placed.error.message);
      state = placed.state;
    },
    state(): PaperAccountState {
      const answer = toProtocolAccountState(state, id, computeAccountMetrics(state, id));
      if (answer === undefined) throw new Error('no state');
      return answer;
    },
  };
}

describe('paper markers', () => {
  it('sits a stop-limit at its stop until it triggers, then at its limit', () => {
    const account = book();
    account.quote(125);
    account.place({
      side: 'buy',
      type: 'stop_limit',
      quantity: 1,
      stopPrice: 130,
      limitPrice: 128,
    });
    expect(paperLines(account.state()).map((line) => [line.price, line.label])).toEqual([
      [130, 'STP LMT BUY 1 @ 130'],
    ]);
    account.quote(131);
    expect(account.state().openOrders.map((order) => order.stopTriggered)).toEqual([true]);
    expect(paperLines(account.state()).map((line) => [line.price, line.label])).toEqual([
      [128, 'STP LMT BUY 1 @ 128'],
    ]);
  });

  it('draws a position at its entry, in its side’s colour, solid', () => {
    const account = book();
    account.quote(125);
    account.place({ side: 'sell', type: 'market', quantity: 2 });
    account.quote(120);
    expect(paperLines(account.state())).toEqual([
      {
        market: 'BINANCE:BTCUSDT',
        price: 125,
        tone: 'down',
        dashed: false,
        label: 'SHORT 2 @ 125  +$10.00',
      },
    ]);
  });

  it('draws no positions, or no orders, when the account’s settings say so', () => {
    const quiet = book({ showPositionsOnChart: false });
    quiet.quote(125);
    quiet.place({ side: 'buy', type: 'market', quantity: 1 });
    quiet.place({ side: 'buy', type: 'limit', quantity: 1, limitPrice: 110 });
    expect(paperLines(quiet.state()).map((line) => line.label)).toEqual(['LMT BUY 1 @ 110']);

    const bare = book({ showOrdersOnChart: false });
    bare.quote(125);
    bare.place({ side: 'buy', type: 'market', quantity: 1 });
    bare.place({ side: 'buy', type: 'limit', quantity: 1, limitPrice: 110 });
    expect(paperLines(bare.state()).map((line) => line.label)).toEqual(['LONG 1 @ 125  $0.00']);
  });

  it('tints a take profit up and a stop loss down, whichever side they close', () => {
    const account = book();
    account.quote(125);
    account.place({
      side: 'sell',
      type: 'limit',
      quantity: 1,
      limitPrice: 126,
      takeProfit: 110,
      stopLoss: 140,
    });
    // A resting entry's exits are drawn before it fills, so its plan shows on the chart.
    expect(paperLines(account.state()).map((line) => [line.label, line.tone])).toEqual([
      ['SL BUY 1 @ 140', 'down'],
      ['TP BUY 1 @ 110', 'up'],
      ['LMT SELL 1 @ 126', 'down'],
    ]);
    account.quote(127);
    expect(paperLines(account.state()).map((line) => [line.label, line.tone])).toEqual([
      ['SHORT 1 @ 127  $0.00', 'down'],
      ['SL BUY 1 @ 140', 'down'],
      ['TP BUY 1 @ 110', 'up'],
    ]);
  });
});
