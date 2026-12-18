// Documents the contract suites store: one valid draft of each kind, and builders for the rows a
// test needs several of.
import type { PineAlert, PriceAlert } from '@md/protocol/alert';
import type { EntityId, EpochMs, MarketRef } from '@md/protocol/base';
import type { Drawing } from '@md/protocol/drawing';
import type { Layout } from '@md/protocol/layout';
import {
  PAPER_SETTINGS_DEFAULTS,
  type PaperAccount,
  type PaperClosedTrade,
  type PaperFill,
  type PaperInstrument,
  type PaperOrder,
} from '@md/protocol/paper';
import type { Script } from '@md/protocol/pine';
import type { Portfolio, PortfolioTransaction, ValuationSnapshot } from '@md/protocol/portfolio';
import type { Watchlist } from '@md/protocol/watchlist';
import type { WebhookEndpoint } from '@md/protocol/webhook';
import type { AlertEventOf } from '../../contracts/repositories/alert-events.ts';
import type { StoredSession } from '../../contracts/repositories/auth.ts';
import type { StoredPaperPosition } from '../../contracts/repositories/paper.ts';
import type { StoredPushDevice } from '../../contracts/repositories/push.ts';
import type { StoredWebhookEndpoint } from '../../contracts/repositories/webhooks.ts';
import type { Draft, Refusal, SealedSecret } from '../../contracts/store.ts';

export const T0: EpochMs = 1_794_873_600_000;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const btc: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
export const eth: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };

/** The value of a result the test expects to succeed. */
export function value<T>(result: { ok: true; value: T } | { ok: false; error: Refusal }): T {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

export const watchlist: Draft<Watchlist> = {
  name: 'Favorites',
  entries: [{ kind: 'market', id: 'row-1', market: btc, name: 'Bitcoin', label: 'BTC' }],
  display: {
    columns: ['last', 'change_percent'],
    sort: { key: 'manual', ascending: true },
    showsDescription: true,
    showsChart: true,
  },
  isFavorites: true,
  createdAt: T0,
  updatedAt: T0,
};

export const layout: Draft<Layout> = {
  name: 'BTC',
  createdAt: T0,
  updatedAt: T0,
  grid: { columns: [['chart-1']] },
  charts: [
    {
      id: 'chart-1',
      market: btc,
      timeframe: '1h',
      chartType: 'candles',
      scaleMode: 'regular',
      pineInstances: [],
      overlays: [],
    },
  ],
  linking: { symbol: false, interval: true, crosshair: true },
  timeSync: { horizontalPosition: true, horizontalZoom: true },
  autosave: true,
};

export const script: Draft<Script> = {
  name: 'RSI',
  kind: 'indicator',
  source: '//@version=6\nindicator("RSI")\nplot(ta.rsi(close, 14))',
  createdAt: T0,
  updatedAt: T0,
};

export const priceAlert: Draft<PriceAlert> = {
  market: btc,
  symbol: 'BTC',
  condition: { kind: 'crossing_up', level: 100_000 },
  currency: 'usd',
  frequency: 'once',
  delivery: { push: true, webhookIds: ['webhook-1'] },
  state: 'active',
  armed: true,
  createdAt: T0,
  updatedAt: T0,
};

export const pineAlert: Draft<PineAlert> = {
  scriptName: 'RSI cross',
  source: '//@version=6\nindicator("RSI cross")\nalert("cross")',
  inputs: {},
  market: btc,
  timeframe: '1h',
  delivery: { push: false, webhookIds: [] },
  state: 'active',
  createdAt: T0,
  updatedAt: T0,
};

export const endpoint: Draft<StoredWebhookEndpoint> = {
  name: 'Discord',
  url: 'https://example.com/hook?key={{secret}}',
  method: 'POST',
  headers: [],
  isJson: false,
  enabled: true,
  secret: 'sealed:discord' as SealedSecret,
  createdAt: T0,
  updatedAt: T0,
};

/** A stored endpoint as the routes answer it: only whether a secret is set. */
export function served(stored: StoredWebhookEndpoint): WebhookEndpoint {
  const { secret, ...rest } = stored;
  return { ...rest, secret: { isSet: secret !== undefined } };
}

export const portfolio: Draft<Portfolio> = {
  name: 'Main',
  baseCurrency: 'usd',
  archived: false,
  holdingsSort: 'current_value',
  createdAt: T0,
  updatedAt: T0,
};

export const line: Drawing = {
  id: 'line-1',
  tool: 'trend_line',
  anchors: [
    { time: T0, price: 90_000 },
    { time: T0 + HOUR, price: 95_000 },
  ],
};

export function session(tokenHash: string, createdAt: EpochMs): Omit<StoredSession, 'id'> {
  return {
    tokenHash,
    createdAt,
    lastSeenAt: createdAt,
    expiresAt: createdAt + 30 * DAY,
    userAgent: 'Mozilla/5.0 (iPhone)',
  };
}

export const device: Omit<StoredPushDevice, 'id'> = {
  name: 'Safari on iPhone',
  service: 'web.push.apple.com',
  createdAt: T0,
  subscription: {
    endpoint: 'https://web.push.apple.com/QGuQyavXutnMH-1',
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
  },
};

export function priceEvent(alertId: EntityId, at: EpochMs): Omit<AlertEventOf<'price'>, 'id'> {
  return {
    kind: 'price',
    at,
    origin: 'live',
    title: 'BTC price alert',
    message: 'BTC alert: 100010',
    push: { state: 'pending', attempts: 0, devices: 0 },
    webhooks: [{ endpointId: 'webhook-1', state: 'pending' }],
    alertId,
    market: btc,
    symbol: 'BTC',
    condition: { kind: 'crossing_up', level: 100_000 },
    observedPrice: 100_010,
    currency: 'usd',
  };
}

export function pineEvent(alertId: EntityId, at: EpochMs): Omit<AlertEventOf<'pine'>, 'id'> {
  return {
    kind: 'pine',
    at,
    origin: 'live',
    title: 'RSI cross · BTCUSDT · 1h',
    message: 'cross',
    webhooks: [],
    alertId,
    market: btc,
    timeframe: '1h',
    scriptName: 'RSI cross',
    barTime: T0,
  };
}

export const instrument: PaperInstrument = {
  market: btc,
  symbol: 'BTCUSDT',
  name: 'Bitcoin',
  assetClass: 'crypto',
  quoteCurrency: 'usdt',
  tickSize: 0.01,
  minimumQuantity: 0.0001,
  quantityIncrement: 0.0001,
  contractMultiplier: 1,
  pointValue: 1,
};

export const paperAccount: Draft<PaperAccount> = {
  name: 'Paper Trading',
  currency: 'usdt',
  initialBalance: 100_000,
  cashBalance: 100_000,
  realizedPnl: 0,
  settings: { ...PAPER_SETTINGS_DEFAULTS },
  createdAt: T0,
};

export function order(accountId: EntityId, id: string, createdAt: EpochMs): PaperOrder {
  return {
    id,
    accountId,
    instrument,
    side: 'buy',
    type: 'limit',
    quantity: 1,
    filledQuantity: 0,
    limitPrice: 90_000,
    timeInForce: 'good_til_canceled',
    status: 'working',
    role: 'entry',
    stopTriggered: false,
    reservedMargin: 90_000,
    createdAt,
    updatedAt: createdAt,
  };
}

export function fill(accountId: EntityId, id: string, at: EpochMs): PaperFill {
  return {
    id,
    orderId: 'order-1',
    accountId,
    instrument,
    side: 'buy',
    quantity: 1,
    price: 90_000,
    commission: 0,
    priceSource: 'bid_ask',
    at,
  };
}

export function position(accountId: EntityId, openedAt: EpochMs): StoredPaperPosition {
  return {
    accountId,
    instrument,
    signedQuantity: 1,
    averageEntryPrice: 90_000,
    realizedGrossPnl: 0,
    commissions: 0,
    openedAt,
    updatedAt: openedAt,
  };
}

export function trade(accountId: EntityId, id: string, exitAt: EpochMs): PaperClosedTrade {
  return {
    id,
    accountId,
    instrument,
    side: 'long',
    entryAt: exitAt - HOUR,
    exitAt,
    entryPrice: 90_000,
    exitPrice: 91_000,
    quantity: 1,
    grossPnl: 1_000,
    commission: 0,
  };
}

export function buy(portfolioId: EntityId, time: EpochMs): Draft<PortfolioTransaction> {
  return {
    portfolioId,
    asset: { market: btc, symbol: 'BTC/USDT', name: 'Bitcoin', quoteCurrency: 'usd' },
    type: 'buy',
    quantity: 1,
    price: 50_000,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time,
    source: 'manual',
    createdAt: time,
    updatedAt: time,
  };
}

export function point(time: EpochMs): ValuationSnapshot {
  return {
    time,
    value: 50_000,
    netContributions: 50_000,
    realizedPnl: 0,
    unrealizedPnl: 0,
    complete: true,
  };
}
