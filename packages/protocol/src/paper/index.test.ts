import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  PAPER_SETTINGS_DEFAULTS,
  PaperAccount,
  PaperAccountCreate,
  PaperAccountList,
  PaperAccountReset,
  PaperAccountSettings,
  PaperAccountState,
  PaperAccountUpdate,
  PaperClosedTrade,
  PaperCommission,
  PaperFill,
  PaperFillPage,
  PaperOrder,
  PaperOrderChanges,
  PaperOrderPage,
  PaperOrderRequest,
  type PaperOrderType,
  PaperPosition,
  PaperPositionClose,
  PaperTradePage,
} from './index.ts';

function roundTrip<T extends z.ZodType>(schema: T, value: z.output<T>): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

/** Refused, with an issue at `path`: the refinement under test fired, not some other check. */
function refused(schema: z.ZodType, value: unknown, path: (string | number)[]): void {
  const result = schema.safeParse(value);
  expect(result.success).toBe(false);
  expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
}

const T0 = 1_763_700_000_000;
const btc = { source: 'binance', symbol: 'BTCUSDT' } as const;

const commissions = {
  none: { kind: 'none' },
  fixed_per_order: { kind: 'fixed_per_order', value: 1 },
  percentage: { kind: 'percentage', value: 0.1 },
  per_contract: { kind: 'per_contract', value: 0.005 },
} as const satisfies Record<PaperCommission['kind'], PaperCommission>;

const account: PaperAccount = {
  id: 'pp_main',
  revision: 4,
  name: 'Paper Trading',
  currency: 'usd',
  initialBalance: 100_000,
  cashBalance: 101_250.4,
  realizedPnl: 1_250.4,
  settings: {
    ...PAPER_SETTINGS_DEFAULTS,
    commission: commissions.percentage,
    leverage: { ...PAPER_SETTINGS_DEFAULTS.leverage, crypto: 5 },
  },
  createdAt: T0 - 86_400_000,
};

const instrument = {
  market: btc,
  symbol: 'BTCUSDT',
  name: 'BTCUSDT',
  assetClass: 'crypto',
  quoteCurrency: 'usdt',
  tickSize: 0.000_000_01,
  minimumQuantity: 0.000_000_01,
  quantityIncrement: 0.000_000_01,
  contractMultiplier: 1,
  pointValue: 1,
} as const;

/** A request of every order type. */
const requests = {
  // A market order's entry is the quote, so the server judges which side its brackets are on.
  market: {
    market: btc,
    side: 'buy',
    type: 'market',
    quantity: 0.5,
    timeInForce: 'good_til_canceled',
    takeProfit: 110_000,
  },
  limit: {
    market: btc,
    side: 'buy',
    type: 'limit',
    quantity: 0.25,
    limitPrice: 95_000,
    timeInForce: 'good_til_canceled',
    takeProfit: 105_000,
    stopLoss: 90_000,
  },
  stop: {
    market: btc,
    side: 'sell',
    type: 'stop',
    quantity: 0.25,
    stopPrice: 92_000,
    timeInForce: 'day',
    takeProfit: 85_000,
    stopLoss: 95_000,
  },
  stop_limit: {
    market: btc,
    side: 'buy',
    type: 'stop_limit',
    quantity: 1,
    stopPrice: 101_000,
    limitPrice: 101_500,
    timeInForce: 'good_til_canceled',
  },
} as const satisfies Record<PaperOrderType, PaperOrderRequest>;

const working: PaperOrder = {
  id: 'po_1',
  accountId: 'pp_main',
  instrument,
  side: 'buy',
  type: 'limit',
  quantity: 0.25,
  filledQuantity: 0,
  limitPrice: 95_000,
  timeInForce: 'good_til_canceled',
  status: 'working',
  role: 'entry',
  stopTriggered: false,
  reservedMargin: 4_750,
  createdAt: T0,
  updatedAt: T0,
};

const takeProfit: PaperOrder = {
  ...working,
  id: 'po_2',
  side: 'sell',
  limitPrice: 105_000,
  status: 'pending_submission',
  role: 'take_profit',
  parentOrderId: 'po_1',
  ocoGroupId: 'oco_1',
  reservedMargin: 0,
};

const { limitPrice: _limit, ...unlimited } = working;
const filled: PaperOrder = {
  ...unlimited,
  id: 'po_3',
  type: 'market',
  quantity: 0.5,
  filledQuantity: 0.5,
  averageFillPrice: 97_250.5,
  status: 'filled',
  reservedMargin: 0,
};

const position: PaperPosition = {
  accountId: 'pp_main',
  instrument,
  signedQuantity: -0.5,
  averageEntryPrice: 97_250.5,
  realizedGrossPnl: 0,
  commissions: 48.63,
  openedAt: T0,
  updatedAt: T0,
  markPrice: 96_000,
  unrealizedPnl: 625.25,
};

describe('paper', () => {
  it('round-trips accounts with every commission', () => {
    expect(Object.keys(commissions).sort()).toEqual(
      PaperCommission.options.map((option) => option.shape.kind.value).sort(),
    );
    for (const commission of Object.values(commissions)) {
      roundTrip(PaperAccount, { ...account, settings: { ...account.settings, commission } });
    }
    roundTrip(PaperAccountList, { accounts: [account], selectedId: 'pp_main' });
    expect(PaperAccountSettings.parse(PAPER_SETTINGS_DEFAULTS)).toEqual(PAPER_SETTINGS_DEFAULTS);
  });

  it('round-trips the account write bodies', () => {
    roundTrip(PaperAccountCreate, { currency: 'eur', initialBalance: 25_000 });
    roundTrip(PaperAccountUpdate, { revision: 4, name: 'Swing' });
    roundTrip(PaperAccountReset, { revision: 4, currency: 'usdt', initialBalance: 50_000 });
    refused(PaperAccountUpdate, { revision: 4 }, []);
    refused(PaperAccountCreate, { currency: 'usd', initialBalance: 0 }, ['initialBalance']);
  });

  it('refuses leverage under 1 and commission over 100%', () => {
    const leverage = { ...PAPER_SETTINGS_DEFAULTS.leverage, stocks: 0.5 };
    refused(PaperAccountSettings, { ...PAPER_SETTINGS_DEFAULTS, leverage }, ['leverage', 'stocks']);
    refused(PaperCommission, { kind: 'percentage', value: 101 }, ['value']);
  });

  it('round-trips an order request of every type', () => {
    for (const request of Object.values(requests)) roundTrip(PaperOrderRequest, request);
  });

  it('refuses a missing price, and one the order type does not take', () => {
    const { limitPrice: _, ...noLimit } = requests.limit;
    refused(PaperOrderRequest, noLimit, ['limitPrice']);
    refused(PaperOrderRequest, { ...requests.market, limitPrice: 95_000 }, ['limitPrice']);
    const { stopPrice: __, ...noStop } = requests.stop;
    refused(PaperOrderRequest, noStop, ['stopPrice']);
    refused(PaperOrderRequest, { ...requests.limit, stopPrice: 90_000 }, ['stopPrice']);
    const { stopPrice: ___, ...halfStopLimit } = requests.stop_limit;
    refused(PaperOrderRequest, halfStopLimit, ['stopPrice']);
  });

  it('refuses a take profit or stop loss on the wrong side of a buy’s entry', () => {
    refused(PaperOrderRequest, { ...requests.limit, takeProfit: 95_000 }, ['takeProfit']);
    refused(PaperOrderRequest, { ...requests.limit, stopLoss: 96_000 }, ['stopLoss']);
  });

  it('refuses a take profit or stop loss on the wrong side of a sell’s entry', () => {
    refused(PaperOrderRequest, { ...requests.stop, takeProfit: 93_000 }, ['takeProfit']);
    refused(PaperOrderRequest, { ...requests.stop, stopLoss: 92_000 }, ['stopLoss']);
  });

  it('round-trips working, bracket and filled orders', () => {
    for (const order of [working, takeProfit, filled]) roundTrip(PaperOrder, order);
    roundTrip(PaperOrder, {
      ...working,
      id: 'po_4',
      status: 'rejected',
      rejectionReason: 'Order rejected: insufficient available funds.',
      reservedMargin: 0,
    });
    roundTrip(PaperOrderPage, { items: [filled, working], nextCursor: 'c_po_1' });
    roundTrip(PaperOrderChanges, { limitPrice: 94_500 });
    refused(PaperOrderChanges, {}, []);
  });

  it('refuses more filled than ordered', () => {
    refused(PaperOrder, { ...filled, filledQuantity: 0.6 }, ['filledQuantity']);
  });

  it('refuses an average fill price without a fill, and a fill without one', () => {
    refused(PaperOrder, { ...working, averageFillPrice: 95_000 }, ['averageFillPrice']);
    const { averageFillPrice: _, ...unpriced } = filled;
    refused(PaperOrder, unpriced, ['averageFillPrice']);
  });

  it('refuses a rejection without a reason, and a reason without a rejection', () => {
    refused(PaperOrder, { ...working, status: 'rejected' }, ['rejectionReason']);
    refused(PaperOrder, { ...working, rejectionReason: 'No.' }, ['rejectionReason']);
  });

  it('refuses a bracket without its entry, and an entry with a parent', () => {
    const { parentOrderId: _, ...orphan } = takeProfit;
    refused(PaperOrder, orphan, ['parentOrderId']);
    refused(PaperOrder, { ...working, parentOrderId: 'po_0' }, ['parentOrderId']);
  });

  it('round-trips fills, positions, trades and the account state', () => {
    const fill = {
      id: 'pf_1',
      orderId: 'po_3',
      accountId: 'pp_main',
      instrument,
      side: 'buy',
      quantity: 0.5,
      price: 97_250.5,
      commission: 48.63,
      priceSource: 'bid_ask',
      at: T0,
    } as const;
    roundTrip(PaperFill, fill);
    roundTrip(PaperFillPage, { items: [fill] });
    roundTrip(PaperPosition, position);
    const { markPrice: _, unrealizedPnl: __, ...unmarked } = position;
    roundTrip(PaperPosition, unmarked);
    const trade = {
      id: 'pt_1',
      accountId: 'pp_main',
      instrument,
      side: 'long',
      entryAt: T0 - 3_600_000,
      exitAt: T0,
      entryPrice: 95_000,
      exitPrice: 97_250.5,
      quantity: 0.25,
      grossPnl: 562.63,
      commission: 48.06,
    } as const;
    roundTrip(PaperClosedTrade, trade);
    roundTrip(PaperTradePage, { items: [trade] });
    roundTrip(PaperAccountState, {
      account,
      metrics: {
        balance: 101_250.4,
        equity: 101_875.65,
        realizedPnl: 1_250.4,
        unrealizedPnl: 625.25,
        positionMargin: 9_600,
        ordersMargin: 4_750,
        availableFunds: 87_525.65,
        marginBuffer: 87_525.65,
      },
      positions: [position],
      openOrders: [working, takeProfit],
    });
    roundTrip(PaperPositionClose, { market: btc, reverse: false });
  });

  it('refuses a flat position, and an unrealized profit without a mark', () => {
    refused(PaperPosition, { ...position, signedQuantity: 0 }, ['signedQuantity']);
    const { markPrice: _, ...unmarked } = position;
    refused(PaperPosition, unmarked, ['unrealizedPnl']);
  });

  it('refuses a finished order among the open ones', () => {
    const state = {
      account,
      metrics: {
        balance: 0,
        equity: 0,
        realizedPnl: 0,
        unrealizedPnl: 0,
        positionMargin: 0,
        ordersMargin: 0,
        availableFunds: 0,
        marginBuffer: 0,
      },
      positions: [],
      openOrders: [filled],
    };
    refused(PaperAccountState, state, ['openOrders']);
  });
});
