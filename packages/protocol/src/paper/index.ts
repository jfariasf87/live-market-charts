// Ported from DegenView src/model/paper/{mod.rs,engine.rs,ticket.rs} (GPL-3.0-only).
// Paper trading: simulated accounts, orders, fills and positions. The server fills orders from the
// market bus around the clock; the engine, margin and tick rules live in @md/core. Orders, fills and
// positions are the engine's state, not user documents: only the account carries a revision.
import { z } from 'zod';
import { EntityId, EpochMs, MarketRef, Revision } from '../base/index.ts';
import { IdParams, PageQuery, pageOf, RevisionField, RevisionQuery } from '../rest/conventions.ts';
import { defineRoutes } from '../route/index.ts';

/** The currencies an account and a market's quote can be in (DegenView's `PaperCurrency`). */
export const PaperCurrency = z.enum(['usd', 'eur', 'gbp', 'jpy', 'usdt', 'usdc']);
export type PaperCurrency = z.infer<typeof PaperCurrency>;

/** What kind of market an instrument is, which picks its leverage (`PaperAssetClass`). */
export const PaperAssetClass = z.enum(['stock', 'crypto', 'forex', 'futures', 'prediction']);
export type PaperAssetClass = z.infer<typeof PaperAssetClass>;

export const PaperOrderSide = z.enum(['buy', 'sell']);
export type PaperOrderSide = z.infer<typeof PaperOrderSide>;

/** `PaperOrderType`. */
export const PaperOrderType = z.enum(['market', 'limit', 'stop', 'stop_limit']);
export type PaperOrderType = z.infer<typeof PaperOrderType>;

/** `PaperTimeInForce`: `day` expires at the end of the market's day; the default is `good_til_canceled`. */
export const PaperTimeInForce = z.enum(['day', 'good_til_canceled']);
export type PaperTimeInForce = z.infer<typeof PaperTimeInForce>;

/**
 * `PaperOrderStatus`. A bracket waits in `pending_submission` until its entry fills; `working` and
 * `partially_filled` are what DegenView's `is_working` counts.
 */
export const PaperOrderStatus = z.enum([
  'pending_submission',
  'working',
  'partially_filled',
  'filled',
  'pending_cancel',
  'canceled',
  'rejected',
  'expired',
]);
export type PaperOrderStatus = z.infer<typeof PaperOrderStatus>;

/** The statuses of an order that is not finished: waiting for its entry, working, or being canceled. */
export const OPEN_ORDER_STATUSES = [
  'pending_submission',
  'working',
  'partially_filled',
  'pending_cancel',
] as const satisfies readonly PaperOrderStatus[];

/** What an order is for: the entry, or one of the brackets it placed (`PaperOrderRole`). */
export const PaperOrderRole = z.enum(['entry', 'take_profit', 'stop_loss']);
export type PaperOrderRole = z.infer<typeof PaperOrderRole>;

/** Where a fill's price came from (`PaperFillPriceSource`). */
export const PaperFillPriceSource = z.enum(['bid_ask', 'last_price_fallback', 'bar_fallback']);
export type PaperFillPriceSource = z.infer<typeof PaperFillPriceSource>;

/** A price on the wire: positive and finite. */
const Price = z.number().positive();

// MARK: Accounts

/** What each order pays (`PaperCommissionConfiguration`). */
export const PaperCommission = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  /** A fixed amount per order, in the account's currency. */
  z.object({ kind: z.literal('fixed_per_order'), value: z.number().min(0) }),
  /** A percentage of the order's notional. */
  z.object({ kind: z.literal('percentage'), value: z.number().min(0).max(100) }),
  /** An amount per unit (share, contract, coin). */
  z.object({ kind: z.literal('per_contract'), value: z.number().min(0) }),
]);
export type PaperCommission = z.infer<typeof PaperCommission>;

/** The leverage policy: a multiple per asset class, 1 for none (`PaperLeverageConfiguration`). */
export const PaperLeverage = z.object({
  stocks: z.number().min(1),
  crypto: z.number().min(1),
  forex: z.number().min(1),
  futures: z.number().min(1),
  prediction: z.number().min(1),
});
export type PaperLeverage = z.infer<typeof PaperLeverage>;

/** An account's simulation and display choices (`PaperAccountSettings`). */
export const PaperAccountSettings = z.object({
  commission: PaperCommission,
  leverage: PaperLeverage,
  /** Ticks every market fill is moved against the order. */
  slippageTicks: z.number().min(0),
  showPositionsOnChart: z.boolean(),
  showOrdersOnChart: z.boolean(),
  showExecutionsOnChart: z.boolean(),
  /** Whether a chart's buy and sell buttons place an order without the ticket. */
  instantOrderPlacement: z.boolean(),
});
export type PaperAccountSettings = z.infer<typeof PaperAccountSettings>;

/** The settings of an account made without any (`PaperAccountSettings::default`). */
export const PAPER_SETTINGS_DEFAULTS: Readonly<PaperAccountSettings> = {
  commission: { kind: 'none' },
  leverage: { stocks: 1, crypto: 1, forex: 1, futures: 1, prediction: 1 },
  slippageTicks: 0,
  showPositionsOnChart: true,
  showOrdersOnChart: true,
  showExecutionsOnChart: true,
  instantOrderPlacement: false,
};

/** A simulated account (`PaperAccount`). */
export const PaperAccount = z.object({
  id: EntityId,
  revision: Revision,
  name: z.string().trim().min(1).max(100),
  /** Its balance's currency (`base_currency`). */
  currency: PaperCurrency,
  initialBalance: Price,
  /** Cash: the initial balance plus realized profit, less commissions. */
  cashBalance: z.number(),
  realizedPnl: z.number(),
  settings: PaperAccountSettings,
  /** When it was made, or last reset. */
  createdAt: EpochMs,
});
export type PaperAccount = z.infer<typeof PaperAccount>;

/** An account's figures at current prices (`PaperAccountMetrics`), in its currency. */
export const PaperAccountMetrics = z.object({
  balance: z.number(),
  /** Balance plus unrealized profit. */
  equity: z.number(),
  realizedPnl: z.number(),
  unrealizedPnl: z.number(),
  /** Margin held by open positions. */
  positionMargin: z.number().min(0),
  /** Margin reserved by working orders. */
  ordersMargin: z.number().min(0),
  /** Equity less both margins: what a new order can use. */
  availableFunds: z.number(),
  marginBuffer: z.number(),
});
export type PaperAccountMetrics = z.infer<typeof PaperAccountMetrics>;

/** Every account, and the one the app trades in (DegenView's `selected_account_id`). */
export const PaperAccountList = z.object({
  accounts: z.array(PaperAccount).max(100),
  selectedId: EntityId.optional(),
});
export type PaperAccountList = z.infer<typeof PaperAccountList>;

/** The body of `POST /paper/accounts`. The new account becomes the selected one. */
export const PaperAccountCreate = z.object({
  /** Default "Paper Trading". */
  name: z.string().trim().min(1).max(100).optional(),
  currency: PaperCurrency,
  initialBalance: Price,
  /** Default `PAPER_SETTINGS_DEFAULTS`. */
  settings: PaperAccountSettings.optional(),
});
export type PaperAccountCreate = z.infer<typeof PaperAccountCreate>;

/** The body of `PATCH /paper/accounts/:id`. */
export const PaperAccountUpdate = z
  .object({
    ...RevisionField,
    name: z.string().trim().min(1).max(100).optional(),
    settings: PaperAccountSettings.optional(),
  })
  .refine(
    (update) => update.name !== undefined || update.settings !== undefined,
    'nothing to change',
  );
export type PaperAccountUpdate = z.infer<typeof PaperAccountUpdate>;

/**
 * The body of `POST /paper/accounts/:id/reset`: start over with this balance. Every order, fill,
 * position and trade of the account goes; the name stays.
 */
export const PaperAccountReset = z.object({
  ...RevisionField,
  currency: PaperCurrency,
  initialBalance: Price,
  settings: PaperAccountSettings.optional(),
});
export type PaperAccountReset = z.infer<typeof PaperAccountReset>;

// MARK: Instruments and orders

/**
 * A tradable market with the rules orders on it follow (`PaperInstrument`), resolved by the server
 * from the market; a client never sends one.
 */
export const PaperInstrument = z.object({
  market: MarketRef,
  /** The market's name as its exchange writes it. */
  symbol: z.string().min(1).max(200),
  name: z.string().min(1).max(500),
  assetClass: PaperAssetClass,
  quoteCurrency: PaperCurrency,
  /** Prices are whole multiples of this: 0.00000001 for crypto, 0.001 Polymarket, 0.01 Kalshi. */
  tickSize: z.number().positive(),
  minimumQuantity: z.number().positive(),
  /** Quantities are whole multiples of this: 1 share for stocks. */
  quantityIncrement: z.number().positive(),
  contractMultiplier: z.number().positive(),
  pointValue: z.number().positive(),
  /** When it expires; absent for a market that never does. */
  expiresAt: EpochMs.optional(),
});
export type PaperInstrument = z.infer<typeof PaperInstrument>;

type PricedOrder = {
  type: PaperOrderType;
  limitPrice?: number | undefined;
  stopPrice?: number | undefined;
};

/** The prices an order type takes: limit for `limit` and `stop_limit`, stop for `stop` and `stop_limit`. */
function checkPrices(order: PricedOrder, ctx: z.RefinementCtx): void {
  const usesLimit = order.type === 'limit' || order.type === 'stop_limit';
  const usesStop = order.type === 'stop' || order.type === 'stop_limit';
  if ((order.limitPrice !== undefined) !== usesLimit) {
    ctx.addIssue({
      code: 'custom',
      path: ['limitPrice'],
      message: usesLimit ? 'A limit price is required.' : 'This order type takes no limit price.',
    });
  }
  if ((order.stopPrice !== undefined) !== usesStop) {
    ctx.addIssue({
      code: 'custom',
      path: ['stopPrice'],
      message: usesStop ? 'A stop price is required.' : 'This order type takes no stop price.',
    });
  }
}

/**
 * The body of `POST /paper/accounts/:id/orders` (`PaperOrderRequest`). A take profit and a stop
 * loss place bracket orders once the entry fills.
 */
export const PaperOrderRequest = z
  .object({
    market: MarketRef,
    side: PaperOrderSide,
    type: PaperOrderType,
    quantity: z.number().positive(),
    limitPrice: Price.optional(),
    stopPrice: Price.optional(),
    timeInForce: PaperTimeInForce,
    takeProfit: Price.optional(),
    stopLoss: Price.optional(),
  })
  .superRefine((order, ctx) => {
    checkPrices(order, ctx);
    // A take profit sits beyond the entry in the trade's favour and a stop loss behind it
    // (`TicketDraft::protection_issue`), judged here against the order's own price; a market
    // order's entry is the quote, which only the server knows.
    const entry = order.type === 'stop' ? order.stopPrice : order.limitPrice;
    if (entry === undefined) return;
    const buy = order.side === 'buy';
    if (
      order.takeProfit !== undefined &&
      (buy ? order.takeProfit <= entry : order.takeProfit >= entry)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['takeProfit'],
        message: buy ? 'Must be above the entry.' : 'Must be below the entry.',
      });
    }
    if (order.stopLoss !== undefined && (buy ? order.stopLoss >= entry : order.stopLoss <= entry)) {
      ctx.addIssue({
        code: 'custom',
        path: ['stopLoss'],
        message: buy ? 'Must be below the entry.' : 'Must be above the entry.',
      });
    }
  });
export type PaperOrderRequest = z.infer<typeof PaperOrderRequest>;

/** The body of `PATCH /paper/accounts/:id/orders/:orderId` (`PaperOrderChanges`): what to change on a working order. */
export const PaperOrderChanges = z
  .object({
    quantity: z.number().positive().optional(),
    limitPrice: Price.optional(),
    stopPrice: Price.optional(),
  })
  .refine(
    (changes) =>
      changes.quantity !== undefined ||
      changes.limitPrice !== undefined ||
      changes.stopPrice !== undefined,
    'nothing to change',
  );
export type PaperOrderChanges = z.infer<typeof PaperOrderChanges>;

/** An order and where it stands (`PaperOrder`). */
export const PaperOrder = z
  .object({
    id: EntityId,
    accountId: EntityId,
    instrument: PaperInstrument,
    side: PaperOrderSide,
    type: PaperOrderType,
    /** The quantity ordered (`original_quantity`). */
    quantity: z.number().positive(),
    filledQuantity: z.number().min(0),
    /** The average price of its fills; absent before the first. */
    averageFillPrice: Price.optional(),
    limitPrice: Price.optional(),
    stopPrice: Price.optional(),
    timeInForce: PaperTimeInForce,
    status: PaperOrderStatus,
    role: PaperOrderRole,
    /** A bracket's entry order. */
    parentOrderId: EntityId.optional(),
    /** Brackets of one entry share a group: when one fills, the other is canceled. */
    ocoGroupId: EntityId.optional(),
    /** Whether a stop or stop-limit order's stop has been reached. */
    stopTriggered: z.boolean(),
    /** Margin held for it while it works. */
    reservedMargin: z.number().min(0),
    /** `rejected` only, and always there: why, for the user. */
    rejectionReason: z.string().min(1).max(500).optional(),
    createdAt: EpochMs,
    updatedAt: EpochMs,
  })
  .superRefine((order, ctx) => {
    checkPrices(order, ctx);
    if (order.filledQuantity > order.quantity) {
      ctx.addIssue({
        code: 'custom',
        path: ['filledQuantity'],
        message: 'more filled than ordered',
      });
    }
    if ((order.averageFillPrice !== undefined) !== order.filledQuantity > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['averageFillPrice'],
        message: 'an average fill price comes with a fill',
      });
    }
    if ((order.rejectionReason !== undefined) !== (order.status === 'rejected')) {
      ctx.addIssue({
        code: 'custom',
        path: ['rejectionReason'],
        message: 'a reason comes with a rejection, and only with it',
      });
    }
    if ((order.parentOrderId !== undefined) !== (order.role !== 'entry')) {
      ctx.addIssue({
        code: 'custom',
        path: ['parentOrderId'],
        message: 'a bracket names its entry; an entry has no parent',
      });
    }
  });
export type PaperOrder = z.infer<typeof PaperOrder>;

/** Path parameters of a route on one order of an account. */
export const PaperOrderParams = z.object({ id: EntityId, orderId: EntityId });
export type PaperOrderParams = z.infer<typeof PaperOrderParams>;

// MARK: Fills, positions, trades

/** One execution (`PaperFill`). */
export const PaperFill = z.object({
  id: EntityId,
  orderId: EntityId,
  accountId: EntityId,
  instrument: PaperInstrument,
  side: PaperOrderSide,
  quantity: z.number().positive(),
  price: Price,
  commission: z.number().min(0),
  priceSource: PaperFillPriceSource,
  at: EpochMs,
});
export type PaperFill = z.infer<typeof PaperFill>;

/** An open position (`PaperPosition`), with its value at the current price when there is one. */
export const PaperPosition = z
  .object({
    accountId: EntityId,
    instrument: PaperInstrument,
    /** Positive long, negative short; a flat position is not listed. */
    signedQuantity: z
      .number()
      .refine((quantity) => quantity !== 0, 'a flat position is not listed'),
    averageEntryPrice: Price,
    /** Profit already taken by partial closes, before commissions. */
    realizedGrossPnl: z.number(),
    commissions: z.number().min(0),
    openedAt: EpochMs,
    updatedAt: EpochMs,
    /** The price it is valued at now; absent while no current price is known. */
    markPrice: Price.optional(),
    /** Its profit at `markPrice`; absent with it. */
    unrealizedPnl: z.number().optional(),
  })
  .refine(
    (position) => (position.markPrice === undefined) === (position.unrealizedPnl === undefined),
    {
      path: ['unrealizedPnl'],
      message: 'unrealized profit needs a mark price',
    },
  );
export type PaperPosition = z.infer<typeof PaperPosition>;

/** A position closed in full or in part (`PaperClosedTrade`). */
export const PaperClosedTrade = z.object({
  id: EntityId,
  accountId: EntityId,
  instrument: PaperInstrument,
  side: z.enum(['long', 'short']),
  entryAt: EpochMs,
  exitAt: EpochMs,
  entryPrice: Price,
  exitPrice: Price,
  quantity: z.number().positive(),
  grossPnl: z.number(),
  commission: z.number().min(0),
});
export type PaperClosedTrade = z.infer<typeof PaperClosedTrade>;

/** What the trading panel shows of one account, in one answer. */
export const PaperAccountState = z.object({
  account: PaperAccount,
  metrics: PaperAccountMetrics,
  positions: z.array(PaperPosition),
  /** Orders that are not finished, brackets included, newest first. */
  openOrders: z
    .array(PaperOrder)
    .refine(
      (orders) =>
        orders.every((order) =>
          (OPEN_ORDER_STATUSES as readonly PaperOrderStatus[]).includes(order.status),
        ),
      'a finished order is not open',
    ),
});
export type PaperAccountState = z.infer<typeof PaperAccountState>;

/**
 * The body of `POST /paper/accounts/:id/positions/close`: a market order against the position in
 * this market, of its size to close it or twice its size to reverse it.
 */
export const PaperPositionClose = z.object({ market: MarketRef, reverse: z.boolean() });
export type PaperPositionClose = z.infer<typeof PaperPositionClose>;

export const PaperOrderPage = pageOf(PaperOrder);
export type PaperOrderPage = z.infer<typeof PaperOrderPage>;
export const PaperFillPage = pageOf(PaperFill);
export type PaperFillPage = z.infer<typeof PaperFillPage>;
export const PaperTradePage = pageOf(PaperClosedTrade);
export type PaperTradePage = z.infer<typeof PaperTradePage>;

// MARK: Routes

export const routes = defineRoutes({
  accounts: { method: 'GET', path: '/paper/accounts', response: PaperAccountList },
  createAccount: {
    method: 'POST',
    path: '/paper/accounts',
    body: PaperAccountCreate,
    response: PaperAccount,
  },
  account: {
    method: 'GET',
    path: '/paper/accounts/:id',
    params: IdParams,
    response: PaperAccountState,
  },
  updateAccount: {
    method: 'PATCH',
    path: '/paper/accounts/:id',
    params: IdParams,
    body: PaperAccountUpdate,
    response: PaperAccount,
  },
  /** Deletes the account and all it holds. */
  removeAccount: {
    method: 'DELETE',
    path: '/paper/accounts/:id',
    params: IdParams,
    query: RevisionQuery,
    response: null,
  },
  selectAccount: {
    method: 'POST',
    path: '/paper/accounts/:id/select',
    params: IdParams,
    response: PaperAccountList,
  },
  resetAccount: {
    method: 'POST',
    path: '/paper/accounts/:id/reset',
    params: IdParams,
    body: PaperAccountReset,
    response: PaperAccountState,
  },
  /** The order history, newest first, working and finished. */
  orders: {
    method: 'GET',
    path: '/paper/accounts/:id/orders',
    params: IdParams,
    query: PageQuery,
    response: PaperOrderPage,
  },
  /**
   * Places an order. Fails with `paper_invalid_quantity`, `paper_invalid_price`,
   * `paper_unsupported_currency` or `paper_unsupported_market` before it exists, and with
   * `paper_insufficient_funds`, `paper_no_market_data` or `paper_stale_market_data` when it is
   * refused on acceptance, after which it stays in the history as `rejected`.
   */
  placeOrder: {
    method: 'POST',
    path: '/paper/accounts/:id/orders',
    params: IdParams,
    body: PaperOrderRequest,
    response: PaperOrder,
  },
  /** Fails with `paper_order_not_modifiable` once the order has finished. */
  modifyOrder: {
    method: 'PATCH',
    path: '/paper/accounts/:id/orders/:orderId',
    params: PaperOrderParams,
    body: PaperOrderChanges,
    response: PaperOrder,
  },
  cancelOrder: {
    method: 'POST',
    path: '/paper/accounts/:id/orders/:orderId/cancel',
    params: PaperOrderParams,
    response: PaperOrder,
  },
  /** Answers with the market order it placed. */
  closePosition: {
    method: 'POST',
    path: '/paper/accounts/:id/positions/close',
    params: IdParams,
    body: PaperPositionClose,
    response: PaperOrder,
  },
  fills: {
    method: 'GET',
    path: '/paper/accounts/:id/fills',
    params: IdParams,
    query: PageQuery,
    response: PaperFillPage,
  },
  trades: {
    method: 'GET',
    path: '/paper/accounts/:id/trades',
    params: IdParams,
    query: PageQuery,
    response: PaperTradePage,
  },
});
