// Tests of paper trading on the chart page over the shell's fake server, whose paper routes run
// `@md/core/paper`'s engine: the toolbar opens the panel; an account is created; an order is
// placed, edited and cancelled; a position is closed; a fill shows without a reload; reset and
// delete ask first; the markers are drawn on the chart; the loading and failed states; and an
// account's settings, saved as they are edited at the account's revision, one write at a time, with
// a conflict reading the account again; and the fill sound.
import type { ChartOptions } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { gather, paintAll, testEngine } from '@md/chart/testing';
import {
  cancelOrder,
  closePosition,
  computeAccountMetrics,
  createAccount,
  deleteAccount,
  modifyOrder,
  onQuote,
  placeOrder,
  reset,
  selectAccount,
  updateAccount,
} from '@md/core/paper/engine';
import {
  createChartInstrument,
  createEmptyState,
  type EngineResult,
  type PaperEngineState,
  paperErrorToProtocolCode,
  toEngineOrderRequest,
  toProtocolAccountList,
  toProtocolAccountState,
} from '@md/core/paper/types';
import type { MarketRef } from '@md/protocol/base';
import type { ErrorCode } from '@md/protocol/errors';
import {
  PaperAccountCreate,
  PaperAccountReset,
  PaperAccountUpdate,
  PaperOrderChanges,
  PaperOrderRequest,
  PaperPositionClose,
} from '@md/protocol/paper';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeTimers,
  FakeWebSocket,
  hasText,
  problemOf,
  renderApp,
  settle,
  submit,
  type,
  viewport,
} from '../../app/testing.tsx';
import type { ChartSeams } from '../chart/ChartPage.tsx';
import { chartFeature } from '../chart/feature.tsx';
import { bars, ChartServer, HOUR, openMenu, pageOf } from '../chart/testing.tsx';
import { POLL_MS } from './api.ts';
import { SETTINGS_PAUSE_MS } from './settings.ts';
import { usePaperUi } from './store.ts';

const LINK = '/chart?source=binance&symbol=BTCUSDT&timeframe=1h&type=candles';
const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ETH: MarketRef = { source: 'binance', symbol: 'ETHUSDT' };
/** Where the test candles end: the chart's clock. */
const NOW = 1_699_999_200_000 + 60 * HOUR;

function json(status: number, body: unknown, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
}

function problem(code: ErrorCode, detail?: string): Response {
  return json(
    problemOf(code).status,
    problemOf(code, detail === undefined ? {} : { detail }),
    'application/problem+json',
  );
}

/** The chart page's fake server, with paper trading run by the engine the real server runs. */
class PaperServer extends ChartServer {
  state: PaperEngineState = createEmptyState();
  /** The accounts list answers this instead, while set. */
  accountsFailure: ErrorCode | undefined;
  /** The accounts list waits for this, while set. */
  accountsHeld: Promise<void> | undefined;
  /** Every `PATCH /paper/accounts/:id` body, in order. */
  readonly updates: PaperAccountUpdate[] = [];
  /** An account's update waits for this, while set, before its revision is checked. */
  updatesHeld: Promise<void> | undefined;
  #next = 0;
  readonly #chart: typeof fetch = (this as ChartServer).fetch;

  #context() {
    return {
      now: NOW,
      nextId: () => {
        this.#next += 1;
        return `p-${this.#next}`;
      },
    };
  }

  /** Renames the selected account, as another tab would: its revision moves on. */
  renameElsewhere(name: string): void {
    const id = this.state.selectedAccountId;
    if (id === undefined) throw new Error('no account');
    const renamed = updateAccount(this.state, id, { name });
    if (!renamed.ok) throw new Error('not renamed');
    this.state = renamed.state;
  }

  /** Adds an account, selected, as a person creating it would. */
  open(name: string, initialBalance: number): string {
    const made = createAccount(
      this.state,
      { name, currency: 'usd', initialBalance },
      this.#context(),
    );
    if (!made.ok) throw new Error('not made');
    this.state = made.state;
    return made.value;
  }

  /** A quote of `market` at `last` reaches the engine, as the server's market bus brings one. */
  quote(market: MarketRef, last: number): void {
    const result = onQuote(this.state, market, last, this.#context());
    this.state = result.state ?? this.state;
  }

  /** A limit buy in the selected account, placed as another tab would place it. */
  limitBuy(market: MarketRef, quantity: number, limitPrice: number): void {
    const accountId = this.state.selectedAccountId;
    if (accountId === undefined) throw new Error('no account');
    const instrument = createChartInstrument(market.symbol, market.symbol, market.source);
    const placed = placeOrder(
      this.state,
      toEngineOrderRequest(
        accountId,
        {
          market,
          side: 'buy',
          type: 'limit',
          quantity,
          limitPrice,
          timeInForce: 'good_til_canceled',
        },
        instrument,
      ),
      this.#context(),
    );
    if (!placed.ok) throw new Error(placed.error.message);
    this.state = placed.state;
  }

  #step<T>(result: EngineResult<T>, answer: (value: T) => unknown): Response {
    if (result.state !== undefined) this.state = result.state;
    if (!result.ok) return problem(paperErrorToProtocolCode(result.error), result.error.message);
    return json(200, answer(result.value));
  }

  #accountState(id: string) {
    return toProtocolAccountState(this.state, id, computeAccountMetrics(this.state, id));
  }

  #order(id: string) {
    return this.state.orders.find((order) => order.id === id);
  }

  async #paper(method: string, path: string, body: unknown, query: URLSearchParams) {
    const parts = path.split('/').slice(3); // after /api/paper
    const [, id, what, orderId, action] = parts;
    if (parts[0] !== 'accounts') return problem('not_found');
    if (id === undefined) {
      if (method === 'GET') {
        if (this.accountsHeld !== undefined) await this.accountsHeld;
        if (this.accountsFailure !== undefined) return problem(this.accountsFailure);
        return json(200, toProtocolAccountList(this.state));
      }
      const created = PaperAccountCreate.parse(body);
      return this.#step(createAccount(this.state, created, this.#context()), (made) =>
        this.state.accounts.find((account) => account.id === made),
      );
    }
    const account = this.state.accounts.find((each) => each.id === id);
    if (account === undefined) return problem('not_found');
    if (what === undefined) {
      if (method === 'GET') return json(200, this.#accountState(id));
      if (method === 'DELETE') {
        if (Number(query.get('revision')) !== account.revision) return problem('revision_conflict');
        const removed = deleteAccount(this.state, id);
        if (!removed.ok) return problem(paperErrorToProtocolCode(removed.error));
        this.state = removed.state;
        return new Response(null, { status: 204 });
      }
      const update = PaperAccountUpdate.parse(body);
      this.updates.push(update);
      if (this.updatesHeld !== undefined) await this.updatesHeld;
      const now = this.state.accounts.find((each) => each.id === id);
      if (now === undefined) return problem('not_found');
      if (update.revision !== now.revision) {
        const conflict = problemOf('revision_conflict', { revision: now.revision });
        return json(conflict.status, conflict, 'application/problem+json');
      }
      return this.#step(updateAccount(this.state, id, update), (updated) => updated);
    }
    if (what === 'select') {
      return this.#step(selectAccount(this.state, id), () => toProtocolAccountList(this.state));
    }
    if (what === 'reset') {
      const wanted = PaperAccountReset.parse(body);
      return this.#step(reset(this.state, this.#context(), { accountId: id, ...wanted }), () =>
        this.#accountState(id),
      );
    }
    const page = <T extends { readonly accountId: string }>(items: readonly T[]) =>
      json(200, { items: items.filter((each) => each.accountId === id).toReversed() });
    if (what === 'fills') return page(this.state.fills);
    if (what === 'trades') return page(this.state.closedTrades);
    if (what === 'positions') {
      const close = PaperPositionClose.parse(body);
      return this.#step(
        closePosition(this.state, id, close.market, close.reverse, this.#context()),
        (placed) => this.#order(placed),
      );
    }
    if (orderId === undefined) {
      if (method === 'GET') return page(this.state.orders);
      const request = PaperOrderRequest.parse(body);
      const instrument = createChartInstrument(
        request.market.symbol,
        request.market.symbol,
        request.market.source,
      );
      return this.#step(
        placeOrder(this.state, toEngineOrderRequest(id, request, instrument), this.#context()),
        (placed) => this.#order(placed),
      );
    }
    if (action === 'cancel') {
      return this.#step(cancelOrder(this.state, orderId, this.#context()), () =>
        this.#order(orderId),
      );
    }
    const changes = PaperOrderChanges.parse(body);
    return this.#step(modifyOrder(this.state, orderId, changes, this.#context()), () =>
      this.#order(orderId),
    );
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.startsWith('/api/paper')) return this.#chart(input, init);
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${url.pathname}`);
    if (this.offline) throw new TypeError('Failed to fetch');
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return this.#paper(method, url.pathname, body, url.searchParams);
  };
}

/** Lets the page run until `done` holds: its code arrives by a dynamic import, in real time. */
async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('The page never got there.');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  await settle();
}

/** The chart page over a `PaperServer`, its candles loaded, and the paper panel as asked. */
async function renderPaper(prepare: (server: PaperServer) => void = () => undefined) {
  const server = new PaperServer();
  prepare(server);
  const timers = new FakeTimers();
  const engines: ChartEngine[] = [];
  let chimes = 0;
  const seams: ChartSeams = {
    createChart: (_host: HTMLElement, options: ChartOptions) => {
      const engine = testEngine({ palette: options.palette });
      engines.push(engine);
      return engine;
    },
    now: () => NOW,
    timer: timers.timer,
    playFillSound: () => {
      chimes += 1;
    },
  };
  const app = renderApp({ server, path: LINK, features: [chartFeature(seams)], timers });
  await until(() => engines.length > 0 && FakeWebSocket.made.length > 0);
  const socket = FakeWebSocket.last();
  await act(async () => socket.open());
  await act(async () => server.only().answer(pageOf(bars(0, 60), true)));
  await settle();
  return { ...app, server, timers, engines, chimes: () => chimes };
}

/** Opens the panel from the toolbar and lets it load. */
async function openPanel(): Promise<void> {
  await click(button('Show paper trading'));
  await settle();
}

function panel(): HTMLElement {
  const found = document.querySelector<HTMLElement>('aside[aria-label="Paper trading"]');
  if (found === null) throw new Error('The panel is not open.');
  return found;
}

function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (found === null) throw new Error('No dialog is open.');
  return found;
}

function menuRow(label: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((each) =>
    (each.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label),
  );
  if (found === undefined) throw new Error(`No menu row reads ${label}.`);
  return found;
}

async function pickRow(label: string): Promise<void> {
  await act(async () => {
    menuRow(label).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
}

/** Types a limit buy of `quantity` at `price` into the ticket and places it. */
async function placeLimit(quantity: string, price: string): Promise<void> {
  await click(button('Limit', panel()));
  await type(byLabel('Quantity', panel()), quantity);
  await type(byLabel('Limit price', panel()), price);
  await click(button(`Buy ${quantity} BTCUSDT`, panel()));
  await settle();
}

/** The texts the newest chart's overlay paints now: the paper markers' tags among them. */
function overlayTexts(engines: readonly ChartEngine[]): string[] {
  const engine = engines.at(-1);
  if (engine === undefined) throw new Error('No chart was made.');
  return gather(paintAll(engine).overlay.displayList()).texts.map((each) => each.text);
}

/** Lets the panel's poll come round once. */
async function poll(timers: FakeTimers): Promise<void> {
  await act(async () => timers.advance(POLL_MS));
  await settle();
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
  usePaperUi.setState({ panelOpen: false });
});
afterEach(cleanup);

describe('the paper trading panel', () => {
  it('opens from the toolbar and creates the first account', async () => {
    await renderPaper();
    await openPanel();
    expect(hasText('No paper account yet', panel())).toBe(true);
    await click(button('Create Account', panel()));
    await settle();
    await type(byLabel('Name', dialog()), 'Main');
    await type(byLabel('Starting balance', dialog()), '25000');
    await submit(byLabel('Starting balance', dialog()));
    await settle();
    expect(byText('Main', panel()).tagName).toBe('SPAN');
    expect(hasText('$25,000.00', panel())).toBe(true);
    expect(button('Hide paper trading').getAttribute('aria-pressed')).toBe('true');
    await click(button('Close paper trading'));
    expect(document.querySelector('aside[aria-label="Paper trading"]')).toBeNull();
  });

  it('places an order, edits it and cancels it', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 10_000));
    server.quote(BTC, 140);
    await openPanel();
    await placeLimit('1', '120');
    expect(hasText('Order placed: 1 BTCUSDT.', panel())).toBe(true);
    await click(button('Orders 1', panel()));
    expect(hasText('LMT BUY', panel())).toBe(true);
    expect(hasText('1 @ 120', panel())).toBe(true);

    await click(button('Edit', panel()));
    await settle();
    await type(byLabel('Limit price', dialog()), '121');
    await click(button('Save', dialog()));
    await settle();
    expect(hasText('1 @ 121', panel())).toBe(true);

    await click(button('Cancel Order', panel()));
    await settle();
    expect(hasText('No working orders.', panel())).toBe(true);
    expect(server.state.orders.map((order) => order.status)).toEqual(['canceled']);
  });

  it('shows a fill without a reload, and closes the position', async () => {
    const { server, timers } = await renderPaper((paper) => paper.open('Main', 10_000));
    server.quote(BTC, 140);
    await openPanel();
    await placeLimit('2', '120');
    expect(hasText('No open positions.', panel())).toBe(true);
    server.quote(BTC, 119);
    await poll(timers);
    expect(hasText('LONG', panel())).toBe(true);
    expect(hasText('2 @ 119 · 119', panel())).toBe(true);
    await click(button('Fills', panel()));
    await settle();
    expect(hasText('2 @ 119', panel())).toBe(true);

    await click(button('Positions 1', panel()));
    await click(button('Close', panel()));
    await settle();
    expect(hasText('No open positions.', panel())).toBe(true);
    await click(button('Trades', panel()));
    await settle();
    expect(hasText('Long 2 · 119 → 119', panel())).toBe(true);
  });

  it('says why an order is refused', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 100));
    server.quote(BTC, 140);
    await openPanel();
    await type(byLabel('Quantity', panel()), '1');
    await click(button('Buy 1 BTCUSDT', panel()));
    await settle();
    expect(
      hasText('Not enough available funds', panel()),
      'the catalog message for insufficient funds',
    ).toBe(true);
  });

  it('asks before resetting an account, and starts it over', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 10_000));
    server.quote(BTC, 140);
    await openPanel();
    await type(byLabel('Quantity', panel()), '1');
    await click(button('Buy 1 BTCUSDT', panel()));
    await settle();
    await openMenu(button('Paper account', panel()));
    await pickRow('Reset…');
    expect(byText('Reset Main?', dialog()).tagName).toBe('H2');
    expect(server.state.positions).toHaveLength(1);
    await type(byLabel('Starting balance', dialog()), '5000');
    await click(button('Reset Account', dialog()));
    await settle();
    expect(server.state.positions).toEqual([]);
    expect(hasText('$5,000.00', panel())).toBe(true);
  });

  it('asks before deleting an account', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 10_000));
    await openPanel();
    await openMenu(button('Paper account', panel()));
    await pickRow('Delete…');
    expect(byText('Delete Main?', dialog()).tagName).toBe('H2');
    expect(server.state.accounts).toHaveLength(1);
    await click(button('Delete', dialog()));
    await settle();
    expect(server.state.accounts).toEqual([]);
    expect(hasText('No paper account yet', panel())).toBe(true);
  });

  it('renames and switches accounts', async () => {
    const { server } = await renderPaper((paper) => {
      paper.open('First', 1_000);
      paper.open('Second', 2_000);
    });
    await openPanel();
    expect(button('Paper account', panel()).textContent).toBe('Second');
    await openMenu(button('Paper account', panel()));
    await pickRow('First');
    expect(button('Paper account', panel()).textContent).toBe('First');
    await openMenu(button('Paper account', panel()));
    await pickRow('Rename…');
    await type(byLabel('Name', dialog()), 'Swing');
    await click(button('Rename', dialog()));
    await settle();
    expect(server.state.accounts.map((account) => account.name)).toEqual(['Swing', 'Second']);
    expect(button('Paper account', panel()).textContent).toBe('Swing');
  });

  it('draws the working orders and the positions on the chart', async () => {
    const { server, engines, timers } = await renderPaper((paper) => paper.open('Main', 10_000));
    server.quote(BTC, 140);
    await openPanel();
    await placeLimit('1', '120');
    const texts = () =>
      gather(paintAll(engines.at(-1) as ChartEngine).overlay.displayList()).texts.map(
        (each) => each.text,
      );
    expect(texts()).toContain('LMT BUY 1 @ 120');
    server.quote(BTC, 119);
    await poll(timers);
    expect(texts().some((text) => text.startsWith('LONG 1 @ 119'))).toBe(true);
    expect(texts()).not.toContain('LMT BUY 1 @ 120');
  });

  it('keeps polling: a later fill shows without a reload too', async () => {
    const { server, timers } = await renderPaper((paper) => paper.open('Main', 10_000));
    server.quote(BTC, 140);
    await openPanel();
    await placeLimit('1', '120');
    await placeLimit('1', '110');
    server.quote(BTC, 119);
    await poll(timers);
    expect(hasText('1 @ 119 · 119', panel())).toBe(true);
    server.quote(BTC, 109);
    await poll(timers);
    expect(hasText('2 @ 114 · 109', panel())).toBe(true);
    await poll(timers);
    expect(hasText('2 @ 114 · 109', panel())).toBe(true);
  });

  it('keeps the chart’s markers current while the panel is closed', async () => {
    const { server, engines, timers } = await renderPaper((paper) => {
      paper.open('Main', 10_000);
      paper.quote(BTC, 140);
      paper.limitBuy(BTC, 1, 120);
    });
    expect(document.querySelector('aside[aria-label="Paper trading"]')).toBeNull();
    expect(overlayTexts(engines)).toContain('LMT BUY 1 @ 120');
    server.quote(BTC, 119);
    await poll(timers);
    expect(overlayTexts(engines)).not.toContain('LMT BUY 1 @ 120');
    expect(overlayTexts(engines).some((text) => text.startsWith('LONG 1 @ 119'))).toBe(true);
  });

  it('draws on a chart only the markers of its own market', async () => {
    const { engines } = await renderPaper((paper) => {
      paper.open('Main', 10_000);
      paper.quote(BTC, 140);
      paper.quote(ETH, 150);
      paper.limitBuy(BTC, 1, 125);
      paper.limitBuy(ETH, 2, 130);
    });
    expect(overlayTexts(engines)).toContain('LMT BUY 1 @ 125');
    expect(overlayTexts(engines)).not.toContain('LMT BUY 2 @ 130');
  });

  it('says it is loading, and that it failed with a way to try again', async () => {
    let release: () => void = () => undefined;
    const { server } = await renderPaper((paper) => {
      paper.accountsHeld = new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    await openPanel();
    expect(panel().querySelector('[aria-label="Loading paper trading"]')).not.toBeNull();
    server.accountsFailure = 'storage_unavailable';
    await act(async () => release());
    await settle();
    server.accountsHeld = undefined;
    expect(hasText('Paper trading didn’t load', panel())).toBe(true);
    server.accountsFailure = undefined;
    await click(button('Try again', panel()));
    await settle();
    expect(hasText('No paper account yet', panel())).toBe(true);
  });
});

/** The switch named `name` in `root`. */
function switchIn(root: HTMLElement, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(
    (each) =>
      document.getElementById(each.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  );
  if (found === undefined) throw new Error(`No switch is named ${name}.`);
  return found;
}

/** Opens the selected account's settings sheet from the panel's account menu. */
async function openSettings(): Promise<HTMLElement> {
  await openMenu(button('Paper account', panel()));
  await pickRow('Account Settings…');
  return dialog();
}

/** Moves the focus out of `input`, as a tap elsewhere does. */
async function leave(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await settle();
}

describe('the fill sound', () => {
  it('chimes for a new fill, not for the fills already made', async () => {
    const { server, timers, chimes } = await renderPaper((paper) => {
      paper.open('Main', 10_000);
      paper.quote(BTC, 140);
      paper.limitBuy(BTC, 1, 120);
      paper.quote(BTC, 119);
    });
    await poll(timers);
    expect(chimes(), 'the fill made before the page opened').toBe(0);
    server.limitBuy(BTC, 1, 110);
    await poll(timers);
    expect(chimes(), 'a working order is no fill').toBe(0);
    server.quote(BTC, 109);
    await poll(timers);
    expect(chimes()).toBe(1);
    await poll(timers);
    expect(chimes(), 'once for each fill').toBe(1);
  });

  it('stays quiet, and asks for no fills, while the setting is off', async () => {
    const { server, timers, chimes } = await renderPaper((paper) => {
      paper.settings = { paperFillSound: false };
      paper.open('Main', 10_000);
      paper.quote(BTC, 140);
      paper.limitBuy(BTC, 1, 120);
    });
    server.quote(BTC, 119);
    await poll(timers);
    expect(chimes()).toBe(0);
    expect(server.calls.filter((call) => call.endsWith('/fills'))).toEqual([]);
  });
});

describe('an account’s settings', () => {
  it('edits every setting it shows, each saved as it changes at the account’s revision', async () => {
    const { server, timers } = await renderPaper((paper) => paper.open('Main', 10_000));
    await openPanel();
    const sheet = await openSettings();
    expect(hasText('Account Settings', sheet)).toBe(true);
    expect(button('None', sheet).getAttribute('data-state')).toBe('on');

    await click(button('Per order', sheet));
    await settle();
    await type(byLabel('Amount per order (USD)', sheet), '2.5');
    await act(async () => timers.advance(SETTINGS_PAUSE_MS));
    await settle();
    await type(byLabel('Crypto', sheet), '5');
    await leave(byLabel('Crypto', sheet));
    await type(byLabel('Slippage (ticks)', sheet), '2');
    await act(async () => timers.advance(SETTINGS_PAUSE_MS));
    await settle();
    await click(switchIn(sheet, 'Positions'));
    await settle();
    await click(switchIn(sheet, 'Working orders'));
    await settle();
    expect(sheet.textContent, 'controls that would change nothing').not.toMatch(
      /Executions|Instant order placement/,
    );

    expect(server.updates.map((update) => update.revision)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(server.updates.map((update) => update.name)).toEqual(new Array(6).fill(undefined));
    expect(server.state.accounts[0]?.settings).toEqual({
      commission: { kind: 'fixed_per_order', value: 2.5 },
      leverage: { stocks: 1, crypto: 5, forex: 1, futures: 1, prediction: 1 },
      slippageTicks: 2,
      showPositionsOnChart: false,
      showOrdersOnChart: false,
      showExecutionsOnChart: true,
      instantOrderPlacement: false,
    });
    expect(hasText('Saved', sheet)).toBe(true);
  });

  it('writes a typed number once, after the pause, and not one it can’t use', async () => {
    const { server, timers } = await renderPaper((paper) => paper.open('Main', 10_000));
    await openPanel();
    const sheet = await openSettings();
    await type(byLabel('Stocks', sheet), '0.5');
    expect(hasText('Enter 1 or more: 1 is no leverage.', sheet)).toBe(true);
    await act(async () => timers.advance(SETTINGS_PAUSE_MS * 2));
    await settle();
    expect(server.updates).toEqual([]);
    await type(byLabel('Stocks', sheet), '2');
    await type(byLabel('Stocks', sheet), '20');
    await act(async () => timers.advance(SETTINGS_PAUSE_MS - 1));
    await settle();
    expect(server.updates).toEqual([]);
    await act(async () => timers.advance(1));
    await settle();
    expect(server.updates.map((update) => update.settings?.leverage.stocks)).toEqual([20]);
  });

  it('sends one write at a time, each at the revision the last one answered', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 10_000));
    await openPanel();
    const sheet = await openSettings();
    let release: () => void = () => undefined;
    server.updatesHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    await click(switchIn(sheet, 'Positions'));
    await click(switchIn(sheet, 'Working orders'));
    await settle();
    expect(server.updates, 'the second waits for the first').toHaveLength(1);
    server.updatesHeld = undefined;
    await act(async () => release());
    await settle();
    expect(server.updates.map((update) => update.revision)).toEqual([0, 1]);
    expect(server.state.accounts[0]?.settings.showPositionsOnChart).toBe(false);
    expect(server.state.accounts[0]?.settings.showOrdersOnChart).toBe(false);
    expect(hasText(/changed somewhere else/, sheet)).toBe(false);
  });

  it('reads the account again when it changed elsewhere, and says so', async () => {
    const { server } = await renderPaper((paper) => paper.open('Main', 10_000));
    await openPanel();
    const sheet = await openSettings();
    server.renameElsewhere('Swing');
    await click(switchIn(sheet, 'Working orders'));
    await settle();
    expect(hasText(/was changed somewhere else, so its settings were read again/, sheet)).toBe(
      true,
    );
    expect(switchIn(sheet, 'Working orders').getAttribute('aria-checked'), 'the edit went').toBe(
      'true',
    );
    expect(server.state.accounts[0]?.settings.showOrdersOnChart).toBe(true);

    await click(switchIn(sheet, 'Working orders'));
    await settle();
    expect(server.updates.map((update) => update.revision)).toEqual([0, 1]);
    expect(server.state.accounts[0]?.settings.showOrdersOnChart).toBe(false);
    expect(server.state.accounts[0]?.name).toBe('Swing');
    expect(hasText('Saved', sheet)).toBe(true);
  });
});
