// Takes the README's screenshot (`.github/images/charts.png`) of the built app over its sample market:
// a server of its own with temporary data, so no real price and nobody's charts are in it. The
// sample candles come from a fixed seed: only the dates differ from one run to the next.
//
// Usage:
//   pnpm --filter @md/web build
//   pnpm --filter @md/e2e run screenshot
// `MD_E2E_CHANNEL=chrome` takes it with the installed Chrome instead of Playwright's browser.
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { type AppServerHandle, startAppServer } from '../support/server.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const OUTPUT = resolve(ROOT, '.github', 'images', 'charts.png');

function market(symbol: string) {
  return { source: 'binance', symbol } as const;
}

/** A bundled indicator at its defaults, as the picker adds it. */
function indicator(id: string, name: string) {
  return {
    id,
    script: { kind: 'bundled', id },
    name,
    source: readFileSync(resolve(ROOT, 'packages', 'indicators', 'pine', `${id}.pine`), 'utf8'),
    inputs: {},
    visible: true,
    styleOverrides: {},
    engine: 'pinets',
    visualOrder: 'script',
    paneCollapsed: false,
  };
}

/** A `CreateLayoutBody`: the server refuses it, and the script stops, when it no longer is one. */
const LAYOUT = {
  name: 'Overview',
  grid: { columns: [['main'], ['trend', 'compared']] },
  charts: [
    {
      id: 'main',
      market: market('BTCUSDT'),
      timeframe: '1h',
      chartType: 'candles',
      scaleMode: 'regular',
      pineInstances: [
        indicator('bollinger', 'Bollinger Bands'),
        indicator('rsi', 'RSI'),
        indicator('macd', 'MACD'),
      ],
      overlays: [],
    },
    {
      id: 'trend',
      market: market('ETHUSDT'),
      timeframe: '4h',
      chartType: 'heikin_ashi',
      scaleMode: 'regular',
      pineInstances: [indicator('supertrend', 'Supertrend')],
      overlays: [],
    },
    {
      id: 'compared',
      market: market('SOLUSDT'),
      timeframe: '1D',
      chartType: 'area',
      scaleMode: 'percent',
      // Its values would run under the compared market's label at this width.
      canvas: { ohlcReadout: false },
      pineInstances: [],
      overlays: [
        {
          id: 'bitcoin',
          market: market('BTCUSDT'),
          visible: true,
          color: 0xf5a623ff,
          width: 1.5,
          dash: 'solid',
          source: 'close',
          scale: { kind: 'main' },
          showLabel: true,
        },
      ],
    },
  ],
  linking: { symbol: false, interval: false, crosshair: true },
  timeSync: { horizontalPosition: false, horizontalZoom: false },
  autosave: true,
};

/** Calls the server's API and fails on any answer but a success. */
async function call<T>(
  server: AppServerHandle,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const answer = await server.apiRequest<T>(method, path, body === undefined ? {} : { body });
  if (answer.status >= 300) {
    throw new Error(`${method} ${path} answered ${answer.status}: ${JSON.stringify(answer.body)}`);
  }
  return answer.body;
}

async function fillWatchlist(server: AppServerHandle): Promise<void> {
  const { watchlists } = await call<{
    readonly watchlists: readonly { readonly id: string; readonly revision: number }[];
  }>(server, 'GET', '/api/watchlists');
  const [favorites] = watchlists;
  if (favorites === undefined) throw new Error('There is no watchlist to fill.');
  let { revision } = favorites;
  for (const [label, name] of [
    ['BTC', 'Bitcoin'],
    ['ETH', 'Ethereum'],
    ['SOL', 'Solana'],
  ] as const) {
    ({ revision } = await call<{ readonly revision: number }>(
      server,
      'POST',
      `/api/watchlists/${favorites.id}/entries`,
      { revision, entry: { kind: 'market', market: market(`${label}USDT`), name, label } },
    ));
  }
}

async function openLayout(page: Page, server: AppServerHandle): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Password').fill(server.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // The only saved layout, so a browser that never opened one shows it.
  await page.getByRole('button', { name: `Layout: ${LAYOUT.name}` }).waitFor();
  await page
    .getByRole('application')
    .nth(LAYOUT.charts.length - 1)
    .waitFor();
}

const server = await startAppServer();
const channel = process.env.MD_E2E_CHANNEL;
const browser = await chromium.launch(channel === undefined ? {} : { channel });
try {
  await call(server, 'POST', '/api/layouts', LAYOUT);
  await fillWatchlist(server);
  const page = await browser.newPage({
    baseURL: server.baseUrl,
    viewport: { width: 1760, height: 1000 },
    deviceScaleFactor: 1.5,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
  });
  await openLayout(page, server);
  // The first of those left: gone once no chart is loading.
  await page.getByLabel('Loading the chart').first().waitFor({ state: 'detached' });
  // Off every row and chart, whose buttons and crosshair follow the pointer.
  await page.mouse.move(1, 1);
  // The indicators run in a worker, and nothing on the page says when the last one is drawn.
  await page.waitForTimeout(4_000);
  mkdirSync(dirname(OUTPUT), { recursive: true });
  await page.screenshot({ path: OUTPUT, animations: 'disabled' });
  process.stdout.write(`Saved ${OUTPUT}\n`);
} finally {
  await browser.close();
  await server.stop();
}
