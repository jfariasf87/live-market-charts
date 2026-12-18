// Tests of the Portfolio page over the shell's fake server, whose portfolio routes value the ledger
// with `@md/core/portfolio` as the real server does: the navigation entry; a portfolio created;
// transactions added, edited, refused and deleted; the four sections' figures; managing the
// portfolios; import with its preview; export downloading; and the loading, empty and error states.

import { marketKey } from '@md/core/market/instrument';
import { holdingsAndClosed, validateTransaction } from '@md/core/portfolio/accounting';
import { MASK } from '@md/core/portfolio/format';
import { portfolioStatisticsWithClosed } from '@md/core/portfolio/statistics';
import {
  type PortfolioQuote,
  portfolioErrorMessage,
  uniqueCopyName,
} from '@md/core/portfolio/types';
import type { ErrorCode } from '@md/protocol/errors';
import {
  type Portfolio,
  PortfolioCreate,
  type PortfolioImportPreview,
  PortfolioOrder,
  type PortfolioTransaction,
  PortfolioTransactionCreate,
  PortfolioTransactionUpdate,
  PortfolioUpdate,
  type ValuationSnapshot,
} from '@md/protocol/portfolio';
import type { TextFile } from '@md/protocol/rest';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  button,
  byLabel,
  byText,
  cleanup,
  click,
  FakeServer,
  FakeWebSocket,
  hasText,
  problemOf,
  renderApp,
  settle,
  type,
  viewport,
} from '../../app/testing.tsx';
import { feature as aboutFeature } from '../about/feature.tsx';
import { openMenu } from '../chart/testing.tsx';
import { portfolioFeature } from './feature.tsx';
import { LEGACY_PRIVACY_KEY } from './privacy.ts';

const NOW = 1_700_006_400_000 + 2 * 86_400_000;
const BTC = { source: 'binance', symbol: 'BTCUSDT' } as const;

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

/** The shell's fake server, signed in, with the portfolio routes over an in-memory ledger. */
class PortfolioServer extends FakeServer {
  portfolios: Portfolio[] = [];
  transactions: PortfolioTransaction[] = [];
  /** Live prices, by `marketKey`. */
  prices = new Map<string, PortfolioQuote>();
  history: ValuationSnapshot[] = [];
  /** The zone each history request asked for, in order. */
  readonly historyZones: (string | null)[] = [];
  preview: PortfolioImportPreview = { transactions: [], errors: [], warnings: [] };
  /** The list answers this instead, while set. */
  listFailure: ErrorCode | undefined;
  /** The list waits for this, while set. */
  listHeld: Promise<void> | undefined;
  /** What the holdings answer says of the prices, while set. */
  unavailable = false;
  readonly imported: string[] = [];
  /** Every `PATCH /settings` body, in order. */
  readonly settingsPatches: Record<string, unknown>[] = [];
  #settingsRevision = 1;
  #next = 0;
  readonly #shell: typeof fetch = (this as FakeServer).fetch;

  constructor() {
    super();
    this.password = 'a long test passphrase';
    this.signedIn = true;
  }

  #id(prefix: string): string {
    this.#next += 1;
    return `${prefix}-${this.#next}`;
  }

  add(name: string): Portfolio {
    const portfolio: Portfolio = {
      id: this.#id('portfolio'),
      revision: 0,
      name,
      baseCurrency: 'usd',
      archived: false,
      holdingsSort: 'current_value',
      createdAt: NOW,
      updatedAt: NOW,
    };
    this.portfolios.push(portfolio);
    return portfolio;
  }

  record(portfolioId: string, fields: PortfolioTransactionCreate): PortfolioTransaction {
    const transaction: PortfolioTransaction = {
      ...fields,
      id: this.#id('tx'),
      revision: 0,
      portfolioId,
      createdAt: NOW + this.#next,
      updatedAt: NOW + this.#next,
    };
    this.transactions.push(transaction);
    return transaction;
  }

  #own(id: string): PortfolioTransaction[] {
    return this.transactions
      .filter((each) => each.portfolioId === id)
      .toSorted((a, b) => a.time - b.time || a.createdAt - b.createdAt);
  }

  #selection(query: URLSearchParams) {
    const id = query.get('portfolioId');
    const ids = new Set(
      id === null ? this.portfolios.filter((each) => !each.archived).map((each) => each.id) : [id],
    );
    return { ids, currency: (query.get('currency') ?? 'usd') as Portfolio['baseCurrency'] };
  }

  #valued(query: URLSearchParams) {
    const { ids } = this.#selection(query);
    return holdingsAndClosed(this.transactions, ids, undefined, this.prices, NOW);
  }

  #route(method: string, path: string, body: unknown, query: URLSearchParams): Response {
    const parts = path.split('/').slice(2);
    const [root, id, what, transactionId] = parts;
    if (root === 'portfolios' && id === undefined) {
      if (method === 'GET') {
        if (this.listFailure !== undefined) return problem(this.listFailure);
        return json(200, { portfolios: this.portfolios });
      }
      const created = PortfolioCreate.parse(body);
      const portfolio = this.add(created.name);
      portfolio.baseCurrency = created.baseCurrency;
      return json(200, portfolio);
    }
    if (root === 'portfolios' && id !== undefined) {
      const index = this.portfolios.findIndex((each) => each.id === id);
      const portfolio = this.portfolios[index];
      if (portfolio === undefined) return problem('not_found');
      if (what === undefined) {
        if (method === 'DELETE') {
          this.portfolios.splice(index, 1);
          this.transactions = this.transactions.filter((each) => each.portfolioId !== id);
          return new Response(null, { status: 204 });
        }
        const { revision: _revision, ...change } = PortfolioUpdate.parse(body);
        const updated = { ...portfolio, ...change, revision: portfolio.revision + 1 };
        this.portfolios[index] = updated;
        return json(200, updated);
      }
      if (what === 'duplicate') {
        const copy = this.add(
          uniqueCopyName(
            portfolio.name,
            this.portfolios.map((each) => each.name),
          ),
        );
        for (const each of this.#own(id)) this.record(copy.id, each);
        return json(200, copy);
      }
      if (method === 'GET') return json(200, { transactions: this.#own(id) });
      const check = (candidate: PortfolioTransaction, replacing?: string): Response | undefined => {
        const valid = validateTransaction(candidate, replacing, this.transactions);
        if (valid.ok) return undefined;
        return problem(
          valid.error.kind === 'insufficient_holdings'
            ? 'portfolio_insufficient_holdings'
            : 'invalid_request',
          portfolioErrorMessage(valid.error),
        );
      };
      if (transactionId === undefined) {
        const fields = PortfolioTransactionCreate.parse(body);
        // Entered after everything held, as the real server enters it: a tie on time goes last.
        const refused = check({
          ...fields,
          id: 'new',
          revision: 0,
          portfolioId: id,
          createdAt: Number.MAX_SAFE_INTEGER,
          updatedAt: Number.MAX_SAFE_INTEGER,
        });
        return refused ?? json(200, this.record(id, fields));
      }
      const at = this.transactions.findIndex((each) => each.id === transactionId);
      const held = this.transactions[at];
      if (held === undefined) return problem('not_found');
      if (method === 'DELETE') {
        this.transactions.splice(at, 1);
        return new Response(null, { status: 204 });
      }
      const { revision: _revision, ...fields } = PortfolioTransactionUpdate.parse(body);
      const updated = { ...held, ...fields, revision: held.revision + 1 };
      const refused = check(updated, held.id);
      if (refused !== undefined) return refused;
      this.transactions[at] = updated;
      return json(200, updated);
    }
    if (path === '/api/portfolio/order') {
      const { ids } = PortfolioOrder.parse(body);
      this.portfolios = ids.flatMap((each) => this.portfolios.filter((held) => held.id === each));
      return json(200, { portfolios: this.portfolios });
    }
    if (path === '/api/portfolio/holdings') {
      const { currency } = this.#selection(query);
      const valued = this.#valued(query);
      if (!valued.ok) return problem('portfolio_ledger_invalid');
      const unpriced = valued.value.holdings.some((each) => each.price === undefined);
      return json(200, {
        currency,
        asOf: NOW,
        priceStatus: this.unavailable ? 'unavailable' : unpriced ? 'partial' : 'live',
        holdings: this.unavailable ? [] : valued.value.holdings,
        closedPositions: this.unavailable ? [] : valued.value.closed,
      });
    }
    if (path === '/api/portfolio/statistics') {
      const { ids, currency } = this.#selection(query);
      const valued = this.#valued(query);
      if (!valued.ok) return problem('portfolio_ledger_invalid');
      const own = this.transactions.filter((each) => ids.has(each.portfolioId));
      return json(
        200,
        portfolioStatisticsWithClosed(
          currency,
          valued.value.holdings,
          valued.value.closed,
          this.history,
          own,
        ),
      );
    }
    if (path === '/api/portfolio/history') {
      this.historyZones.push(query.get('timeZone'));
      return json(200, {
        currency: this.#selection(query).currency,
        range: query.get('range'),
        points: this.history,
        rebuilding: false,
      });
    }
    if (path === '/api/portfolio/import/preview') return json(200, this.preview);
    if (path === '/api/portfolio/import') {
      for (const each of this.preview.transactions) {
        const { portfolioId, ...fields } = each;
        this.record(portfolioId, fields);
      }
      return json(200, { imported: this.preview.transactions.length });
    }
    if (path === '/api/portfolio/export') {
      return json(200, {
        fileName: `portfolio-${query.get('kind')}.csv`,
        text: 'portfolio,asset_id',
      });
    }
    return problem('not_found');
  }

  override readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const { pathname } = url;
    if (pathname === '/api/settings') {
      const method = init?.method ?? 'GET';
      this.calls.push(`${method} ${pathname}`);
      if (method === 'PATCH') {
        const patch = JSON.parse(String(init?.body)) as Record<string, unknown>;
        this.settingsPatches.push(patch);
        this.settings = { ...this.settings, ...patch };
        this.#settingsRevision += 1;
      }
      return json(200, { revision: this.#settingsRevision, settings: this.settings });
    }
    if (!pathname.startsWith('/api/portfolio')) return this.#shell(input, init);
    const method = init?.method ?? 'GET';
    this.calls.push(`${method} ${pathname}`);
    if (this.offline) throw new TypeError('Failed to fetch');
    if (pathname === '/api/portfolios' && method === 'GET' && this.listHeld !== undefined) {
      await this.listHeld;
    }
    if (pathname === '/api/portfolio/import') this.imported.push(String(init?.body));
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return this.#route(method, pathname, body, url.searchParams);
  };
}

function buy(quantity: number, price: number, time = NOW - 86_400_000): PortfolioTransactionCreate {
  return {
    asset: { market: BTC, symbol: 'BTC/USDT', name: 'Bitcoin', quoteCurrency: 'usd' },
    type: 'buy',
    quantity,
    price,
    priceCurrency: 'usd',
    fee: 0,
    feeCurrency: 'usd',
    time,
    source: 'manual',
  };
}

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

async function renderPortfolio(
  prepare: (server: PortfolioServer) => void = () => undefined,
  path = '/portfolio',
  timeZone = 'UTC',
) {
  const server = new PortfolioServer();
  prepare(server);
  const downloads: TextFile[] = [];
  const app = renderApp({
    server,
    path,
    features: [portfolioFeature({ download: (file) => downloads.push(file), timeZone })],
  });
  await until(
    () =>
      document.querySelector('[aria-label="Portfolio sections"]') !== null ||
      hasText(/portfolios/i),
  );
  return { ...app, server, downloads };
}

function dialog(): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'),
  ].at(-1);
  if (found === undefined) throw new Error('No dialog is open.');
  return found;
}

function select(label: string, value: string, root: ParentNode = document.body): Promise<void> {
  const element = [...root.querySelectorAll('label')].find((each) => each.textContent === label);
  const target = element?.htmlFor ? document.getElementById(element.htmlFor) : null;
  if (!(target instanceof HTMLSelectElement)) throw new Error(`No choice is labelled ${label}.`);
  // Through the prototype's setter, as a person's choice reaches React.
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  return act(async () => {
    setter?.call(target, value);
    target.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function pickRow(label: string): Promise<void> {
  const row = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((each) =>
    (each.textContent ?? '').replace(/\s+/g, ' ').trim().startsWith(label),
  );
  if (row === undefined) throw new Error(`No menu row reads ${label}.`);
  await act(async () => {
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await settle();
}

/** Chooses a file holding `text` in the open import sheet, as a person picking one does. */
async function chooseFile(text: string): Promise<void> {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) throw new Error('No file field is open.');
  const file = new File([text], 'trades.csv', { type: 'text/csv' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
}

async function section(name: string): Promise<void> {
  await click(button(name));
  await settle();
}

beforeEach(() => {
  viewport(1280);
  FakeWebSocket.reset();
});
afterEach(cleanup);

describe('the Portfolio page', () => {
  it('has a navigation entry that leads to the page', async () => {
    const server = new PortfolioServer();
    renderApp({ server, path: '/about', features: [aboutFeature, portfolioFeature()] });
    await until(() => document.querySelector('nav a') !== null);
    const link = [...document.querySelectorAll('nav a')].find(
      (each) => each.textContent?.trim() === 'Portfolio',
    );
    expect(link?.getAttribute('href')).toBe('/portfolio');
    await click(link as HTMLElement);
    await until(() => hasText('No portfolios yet'));
  });

  it('creates the first portfolio, refusing a name another has', async () => {
    const { server } = await renderPortfolio();
    expect(hasText('No portfolios yet')).toBe(true);
    await click(button('Create Portfolio'));
    await settle();
    await type(byLabel('Name', dialog()), 'Main');
    await click(button('EUR', dialog()));
    await click(button('Create Portfolio', dialog()));
    await until(() => document.querySelector('[aria-label="Portfolio sections"]') !== null);
    expect(server.portfolios.map((each) => [each.name, each.baseCurrency])).toEqual([
      ['Main', 'eur'],
    ]);
    expect(button('Portfolio').textContent).toBe('Main');

    await openMenu(button('Portfolio'));
    await pickRow('New Portfolio…');
    await type(byLabel('Name', dialog()), ' main ');
    expect(hasText('Another portfolio has this name.', dialog())).toBe(true);
    expect(button('Create Portfolio', dialog()).disabled).toBe(true);
  });

  it('adds, edits, refuses and deletes transactions', async () => {
    const { server } = await renderPortfolio((paper) => paper.add('Main'));
    await section('Transactions');
    expect(hasText('No transactions yet.')).toBe(true);
    await click(button('Add Transaction'));
    await settle();
    await type(byLabel('Symbol', dialog()), 'BTCUSDT');
    await type(byLabel('Quantity', dialog()), '2');
    await type(byLabel('Price', dialog()), '100');
    await click(button('Add Transaction', dialog()));
    await settle();
    expect(server.transactions.map((each) => [each.asset.symbol, each.quantity])).toEqual([
      ['BTC/USDT', 2],
    ]);
    expect(hasText('BTC/USDT')).toBe(true);

    await click(button('Edit Buy BTC/USDT'));
    await settle();
    await type(byLabel('Quantity', dialog()), '3');
    await click(button('Save', dialog()));
    await settle();
    expect(server.transactions.map((each) => each.quantity)).toEqual([3]);

    await click(button('Add Transaction'));
    await settle();
    await type(byLabel('Symbol', dialog()), 'BTCUSDT');
    await select('Type', 'sell', dialog());
    await type(byLabel('Quantity', dialog()), '5');
    await type(byLabel('Price', dialog()), '120');
    await click(button('Add Transaction', dialog()));
    await settle();
    expect(hasText('Not enough holdings at that date', dialog())).toBe(true);
    await click(button('Cancel', dialog()));
    await settle();

    await click(button('Delete Buy BTC/USDT'));
    await settle();
    expect(byText('Delete this transaction?').tagName).toBe('H2');
    await click(button('Delete', dialog()));
    await settle();
    expect(server.transactions).toEqual([]);
    expect(hasText('No transactions yet.')).toBe(true);
  });

  it('hides the amounts as the setting says, and its eye writes the setting', async () => {
    const { server } = await renderPortfolio((paper) => {
      paper.settings = { portfolioPrivacy: true };
      const main = paper.add('Main');
      paper.record(main.id, buy(2, 100));
      paper.prices.set(marketKey(BTC), { price: 150, previousDayPrice: 140, timestamp: NOW });
    });
    expect(hasText(MASK)).toBe(true);
    expect(hasText('$300.00')).toBe(false);
    expect(button('Show amounts').getAttribute('aria-pressed')).toBe('true');
    await click(button('Show amounts'));
    await settle();
    expect(server.settingsPatches).toEqual([{ portfolioPrivacy: false }]);
    expect(hasText('$300.00')).toBe(true);
    expect(button('Hide amounts').getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem(LEGACY_PRIVACY_KEY), 'nothing kept on the device').toBeNull();
  });

  it('carries over the privacy this device kept, once', async () => {
    localStorage.setItem(LEGACY_PRIVACY_KEY, 'on');
    const { server } = await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.record(main.id, buy(2, 100));
    });
    expect(server.settingsPatches).toEqual([{ portfolioPrivacy: true }]);
    expect(localStorage.getItem(LEGACY_PRIVACY_KEY)).toBeNull();
    expect(hasText(MASK)).toBe(true);
    cleanup();

    localStorage.setItem(LEGACY_PRIVACY_KEY, 'on');
    const again = await renderPortfolio((paper) => {
      paper.settings = { portfolioPrivacy: false };
      paper.add('Main');
    });
    expect(again.server.settingsPatches, 'the setting was written: it wins').toEqual([]);
    expect(localStorage.getItem(LEGACY_PRIVACY_KEY)).toBeNull();
  });

  it('shows the figures of the four sections', async () => {
    await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.record(main.id, buy(2, 100));
      paper.record(main.id, { ...buy(1, 160, NOW - 3_600_000), type: 'sell' });
      paper.prices.set(marketKey(BTC), { price: 150, previousDayPrice: 140, timestamp: NOW });
      paper.history = [
        {
          time: NOW - 86_400_000,
          value: 200,
          netContributions: 200,
          realizedPnl: 0,
          unrealizedPnl: 0,
          complete: true,
        },
        {
          time: NOW,
          value: 150,
          netContributions: 40,
          realizedPnl: 60,
          unrealizedPnl: 50,
          complete: true,
        },
      ];
    });
    expect(hasText('Prices are live')).toBe(true);
    expect(hasText('$150.00')).toBe(true);
    expect(hasText('+$110.00'), 'realized 60 and unrealized 50').toBe(true);
    expect(document.querySelector('[aria-label="Portfolio value over time"]')).not.toBeNull();

    await section('Holdings');
    const row = byText('Bitcoin').closest('tr') as HTMLElement;
    expect(hasText('+7.14%', row), 'the day’s move').toBe(true);
    expect(hasText('100.0%', row)).toBe(true);

    await section('Transactions');
    expect(hasText('2 transactions · 1 buys · 1 sells')).toBe(true);

    await section('Statistics');
    expect(hasText('Win rate')).toBe(true);
    expect(hasText('100%')).toBe(true);
    expect(hasText('$150.00 – $200.00')).toBe(true);
    expect(document.querySelector('[aria-label="Profit by asset"]')).not.toBeNull();
  });

  it('manages the portfolios: order, copy and delete', async () => {
    const { server } = await renderPortfolio((paper) => {
      paper.add('Main');
      paper.add('Other');
    });
    await openMenu(button('Portfolio'));
    await pickRow('Manage Portfolios…');
    await click(button('Move Other up', dialog()));
    await settle();
    expect(server.portfolios.map((each) => each.name)).toEqual(['Other', 'Main']);
    const rows = dialog().querySelectorAll('li');
    await click(button('Duplicate', rows[1] as HTMLElement));
    await settle();
    expect(server.portfolios.map((each) => each.name)).toEqual(['Other', 'Main', 'Main Copy']);
    const copyRow = [...dialog().querySelectorAll('li')].at(-1) as HTMLElement;
    await click(button('Delete', copyRow));
    await settle();
    expect(hasText('Delete Main Copy?')).toBe(true);
    await click(button('Delete', dialog()));
    await settle();
    expect(server.portfolios.map((each) => each.name)).toEqual(['Other', 'Main']);
  });

  it('imports nothing from a file whose preview has errors, or nothing new', async () => {
    const { server } = await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.preview = {
        transactions: [{ ...buy(1, 100), portfolioId: main.id, source: 'csv' }],
        errors: [{ line: 3, message: 'Line 3: unknown portfolio.' }],
        warnings: [],
      };
    });
    await click(button('Import…'));
    await settle();
    await chooseFile('portfolio,asset_id\nMain,Binance:BTCUSDT\nNowhere,x');
    await until(() => hasText('1 error to fix'));
    expect(hasText('Line 3: unknown portfolio.', dialog())).toBe(true);
    expect(button('Import 1 Transaction', dialog()).disabled).toBe(true);

    server.preview = {
      transactions: [],
      errors: [],
      warnings: [{ line: 2, message: 'Line 2: already imported; it is skipped.' }],
    };
    await chooseFile('portfolio,asset_id\nMain,Binance:BTCUSDT');
    await until(() => hasText('Nothing new to import.'));
    expect(button('Import', dialog()).disabled).toBe(true);
    expect(server.imported).toEqual([]);
  });

  it('says an empty file is empty, and asks the server nothing about it', async () => {
    const { server } = await renderPortfolio((paper) => paper.add('Main'));
    await click(button('Import…'));
    await settle();
    await chooseFile('  \n');
    expect(hasText('The file is empty.', dialog())).toBe(true);
    expect(server.calls).not.toContain('POST /api/portfolio/import/preview');
    expect(button('Import', dialog()).disabled).toBe(true);
  });

  it('previews an import, then imports it', async () => {
    const { server } = await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.preview = {
        transactions: [{ ...buy(1, 100), portfolioId: main.id, source: 'csv' }],
        errors: [],
        warnings: [
          {
            line: 2,
            message: 'Line 2: no external_id; repeat imports cannot be deduplicated reliably.',
          },
        ],
      };
    });
    await click(button('Import…'));
    await settle();
    const input = dialog().querySelector<HTMLInputElement>(
      'input[type="file"]',
    ) as HTMLInputElement;
    const file = new File(['portfolio,asset_id\nMain,Binance:BTCUSDT'], 'trades.csv', {
      type: 'text/csv',
    });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await until(() => hasText('Ready to import, with 1 warning'));
    expect(hasText('1 transaction · 1 buy · 0 sells · 1 asset', dialog())).toBe(true);
    expect(hasText('Line 2: no external_id; repeat imports cannot be deduplicated reliably.')).toBe(
      true,
    );
    await click(button('Import 1 Transaction', dialog()));
    await settle();
    expect(server.imported).toHaveLength(1);
    expect(hasText('Imported 1 transaction.')).toBe(true);
    expect(server.transactions).toHaveLength(1);
  });

  it('exports by downloading the file', async () => {
    const { downloads } = await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.record(main.id, buy(1, 100));
    });
    await openMenu(button('Import or Export'));
    await pickRow('Export Transactions');
    await settle();
    expect(downloads.map((each) => each.fileName)).toEqual(['portfolio-transactions.csv']);
    expect(hasText('Saved portfolio-transactions.csv.')).toBe(true);
  });

  it('says when amounts cannot be shown in the currency asked for', async () => {
    await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.record(main.id, buy(1, 100));
      paper.unavailable = true;
    }, '/portfolio?currency=eur');
    expect(
      hasText('Amounts can’t be shown in EUR: no exchange rate for them is available here.'),
    ).toBe(true);
    expect(button('Show in USD')).toBeDefined();
  });

  it('says it is loading, and that it failed with a way to try again', async () => {
    let release: () => void = () => undefined;
    const server = new PortfolioServer();
    server.listHeld = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.listFailure = 'storage_unavailable';
    renderApp({ server, path: '/portfolio', features: [portfolioFeature()] });
    await until(() => document.querySelector('[aria-label="Loading your portfolios"]') !== null);
    server.listHeld = undefined;
    await act(async () => release());
    await until(() => hasText('Your portfolios didn’t load'));
    server.listFailure = undefined;
    server.add('Main');
    await click(button('Try again'));
    await until(() => document.querySelector('[aria-label="Portfolio sections"]') !== null);
  });
});

describe('the Astra review, findings 8 and 9: the value chart', () => {
  /** 21 daily points at UTC midnight from November 1, 2026, worth $100 up to $120. */
  const DAYS: ValuationSnapshot[] = Array.from({ length: 21 }, (_, n) => ({
    time: Date.UTC(2026, 10, 1 + n),
    value: 100 + n,
    netContributions: 100,
    realizedPnl: 0,
    unrealizedPnl: n,
    complete: true,
  }));
  const CHART = 'svg[aria-label="Portfolio value over time"]';

  /** The page over one portfolio whose history is `DAYS`, its dates shown in `timeZone`. */
  async function charted(timeZone: string) {
    const page = await renderPortfolio(
      (paper) => {
        const main = paper.add('Main');
        paper.record(main.id, buy(1, 100));
        paper.history = DAYS;
      },
      '/portfolio',
      timeZone,
    );
    await until(() => document.querySelector(CHART) !== null);
    const svg = document.querySelector(CHART);
    if (!(svg instanceof SVGSVGElement)) throw new Error('No value chart.');
    const caption = () => svg.closest('figure')?.querySelector('figcaption')?.textContent ?? '';
    return { ...page, svg, caption };
  }

  /** A pointer at `clientX, clientY` over `svg`, as the browser sends it. */
  async function point(svg: SVGSVGElement, kind: string, clientX: number, clientY: number) {
    await act(async () => {
      svg.dispatchEvent(new PointerEvent(kind, { bubbles: true, clientX, clientY }));
    });
  }

  it('finding 9: writes the caption, the readout and the table in the zone the history used', async () => {
    const cases = [
      ['UTC', 'Nov 1, 2026 – Nov 21, 2026', 'Nov 1, 2026'],
      ['America/Los_Angeles', 'Oct 31, 2026 – Nov 20, 2026', 'Oct 31, 2026'],
    ] as const;
    for (const [zone, range, first] of cases) {
      const { server, svg, caption } = await charted(zone);
      expect(server.historyZones.at(-1), zone).toBe(zone);
      expect(caption(), zone).toBe(range);
      const rows = [...(svg.closest('figure')?.querySelectorAll('table th') ?? [])];
      expect(rows).toHaveLength(21);
      expect(rows[0]?.textContent, zone).toBe(first);
      // The readout of the point under a tap.
      svg.getScreenCTM = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }) as DOMMatrix;
      await point(svg, 'pointerdown', 8, 50);
      expect(caption(), zone).toBe(`${first}: $100.00`);
      cleanup();
    }
  });

  it('finding 8: reads no point off a chart drawn nowhere', async () => {
    const { svg, caption } = await charted('UTC');
    const range = caption();
    svg.getScreenCTM = () => null;
    await point(svg, 'pointermove', 300, 400);
    expect(caption()).toBe(range);
    svg.getScreenCTM = () => ({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }) as DOMMatrix;
    await point(svg, 'pointermove', 300, 400);
    expect(caption()).toBe(range);
    expect(svg.querySelector('circle')).toBeNull();
  });

  it('finding 8: picks the first, middle and last points under the pointer, wide or phone-wide', async () => {
    // The browser draws the 640 × 200 view box into the element keeping its proportions
    // (`xMidYMid meet`): scaled to fit and centred, with margins at the sides of a wide one.
    const sizes = [
      { width: 1_134, height: 192, left: 120, top: 300 },
      { width: 358, height: 192, left: 16, top: 400 },
    ];
    for (const { width, height, left, top } of sizes) {
      const { svg, caption } = await charted('UTC');
      const scale = Math.min(width / 640, height / 200);
      const e = left + (width - 640 * scale) / 2;
      const f = top + (height - 200 * scale) / 2;
      svg.getBoundingClientRect = () =>
        ({
          left,
          top,
          width,
          height,
          right: left + width,
          bottom: top + height,
          x: left,
          y: top,
        }) as DOMRect;
      svg.getScreenCTM = () => ({ a: scale, b: 0, c: 0, d: scale, e, f }) as DOMMatrix;
      // The line's first point is 8 units in, its last 56 before the right edge.
      const points = [
        [0, 8],
        [10, 8 + 576 / 2],
        [20, 640 - 56],
      ] as const;
      for (const [index, unitsIn] of points) {
        await point(svg, 'pointermove', e + unitsIn * scale, f + 100 * scale);
        const where = `${width} wide, point ${index}`;
        expect(caption(), where).toBe(`Nov ${1 + index}, 2026: $${100 + index}.00`);
        const circle = svg.querySelector('circle');
        expect(Number(circle?.getAttribute('cx')), where).toBeCloseTo(unitsIn, 1);
      }
      cleanup();
    }
  });
});

describe('found during F-20, finding 12: a history the rates cannot cost', () => {
  it('says in the value card that no exchange rate is available, not that it fills in later', async () => {
    // The server leaves the history out when a transaction's price cannot be converted.
    await renderPortfolio((paper) => {
      const main = paper.add('Main');
      paper.record(main.id, buy(1, 100));
      paper.unavailable = true;
    });
    await until(() => document.querySelector('[aria-label="Loading the value history"]') === null);
    const notice = 'Amounts can’t be shown in USD: no exchange rate for them is available here.';
    expect(document.body.textContent?.split(notice).length, 'the status line and the card').toBe(3);
    expect(document.body.textContent).not.toContain('The value history fills in');
  });
});
