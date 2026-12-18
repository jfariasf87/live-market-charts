import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_COOKIE } from '@md/protocol/auth';
import { Problem } from '@md/protocol/errors';
import { TextFile } from '@md/protocol/rest';
import {
  MAX_WATCHLISTS,
  MarketFlags,
  Watchlist,
  WatchlistImportResult,
  WatchlistList,
} from '@md/protocol/watchlist';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../config.ts';
import { ManualClock } from '../contracts/testing/clock.ts';
import { RecordingLogger } from '../contracts/testing/logger.ts';
import { dataFiles, openDataStore } from '../db/index.ts';
import { buildApp } from '../http/app.ts';
import { PROBLEM_CONTENT_TYPE } from '../http/problem.ts';

const ORIGIN_HEADERS = {
  host: '127.0.0.1:8080',
  origin: 'http://127.0.0.1:8080',
} as const;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

async function createWatchlistHarness(options?: { readonly omitRepo?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'md-s04-watchlists-'));
  const clock = new ManualClock(1_700_000_000_000);
  const logger = new RecordingLogger();
  const opened = openDataStore(dataFiles(dir).data, logger);
  if (!opened.ok) throw new Error(`openDataStore failed: ${opened.error.kind}`);

  const config: ServerConfig = {
    dataDir: dir,
    host: '127.0.0.1',
    port: 8080,
    trustProxy: false,
    webRoot: join(dir, 'web'),
    logLevel: 'info',
  };

  const app = await buildApp({
    config,
    clock,
    logger,
    auth: opened.store.auth,
    ...(options?.omitRepo ? {} : { watchlists: opened.store.watchlists }),
  });

  cleanups.push(async () => {
    await app.close();
    opened.store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    headers: ORIGIN_HEADERS,
    payload: { password: 'watchlist-test-password', confirmation: 'watchlist-test-password' },
  });
  expect(setup.statusCode).toBe(200);
  const setCookies = setup.headers['set-cookie'];
  const cookieLine = (Array.isArray(setCookies) ? setCookies : [String(setCookies)]).find((c) =>
    c.startsWith(`${SESSION_COOKIE}=`),
  );
  const cookie = (cookieLine ?? '').split(';')[0] ?? '';

  return { app, store: opened.store, clock, cookie };
}

describe('Watchlists & Flags REST routes (/api/watchlists, /api/watchlist-flags)', () => {
  it('requires a signed-in session (401) on every watchlist and flag route', async () => {
    const h = await createWatchlistHarness();

    const unauthRequests: ReadonlyArray<{
      readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
      readonly url: string;
      readonly payload?: Record<string, unknown>;
    }> = [
      { method: 'GET', url: '/api/watchlists' },
      { method: 'POST', url: '/api/watchlists', payload: { name: 'Crypto' } },
      { method: 'GET', url: '/api/watchlists/list-1' },
      { method: 'PATCH', url: '/api/watchlists/list-1', payload: { revision: 0, name: 'X' } },
      { method: 'DELETE', url: '/api/watchlists/list-1?revision=0' },
      { method: 'POST', url: '/api/watchlists/list-1/duplicate', payload: { name: 'Copy' } },
      {
        method: 'POST',
        url: '/api/watchlists/list-1/entries',
        payload: { revision: 0, entry: { kind: 'section', title: 'Top' } },
      },
      {
        method: 'PATCH',
        url: '/api/watchlists/list-1/entries/entry-1',
        payload: { revision: 0, change: { kind: 'section', collapsed: true } },
      },
      { method: 'DELETE', url: '/api/watchlists/list-1/entries/entry-1?revision=0' },
      {
        method: 'POST',
        url: '/api/watchlists/list-1/reorder',
        payload: { revision: 0, entryIds: ['entry-1'] },
      },
      {
        method: 'POST',
        url: '/api/watchlists/list-1/import',
        payload: { revision: 0, text: 'BINANCE:BTCUSDT' },
      },
      { method: 'GET', url: '/api/watchlists/list-1/export' },
      { method: 'GET', url: '/api/watchlist-flags' },
      {
        method: 'PUT',
        url: '/api/watchlist-flags',
        payload: { market: { source: 'binance', symbol: 'BTCUSDT' }, color: 'red' },
      },
      { method: 'DELETE', url: '/api/watchlist-flags?source=binance&symbol=BTCUSDT' },
    ];

    for (const req of unauthRequests) {
      const res = await h.app.inject({
        method: req.method,
        url: req.url,
        headers: req.method === 'GET' ? {} : ORIGIN_HEADERS,
        ...(req.payload === undefined ? {} : { payload: req.payload }),
      });
      expect(res.statusCode, `${req.method} ${req.url}`).toBe(401);
      expect(res.headers['content-type']).toContain(PROBLEM_CONTENT_TYPE);
      expect(Problem.parse(res.json()).code).toBe('unauthenticated');
    }
  });

  it('auto-creates Favorites first, refuses deleting it, and supports create/get/update/duplicate/remove', async () => {
    const h = await createWatchlistHarness();

    // First GET creates Favorites automatically.
    const listRes = await h.app.inject({
      method: 'GET',
      url: '/api/watchlists',
      headers: { cookie: h.cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = WatchlistList.parse(listRes.json());
    expect(listed.watchlists).toHaveLength(1);
    const favorites = listed.watchlists[0];
    expect(favorites?.isFavorites).toBe(true);
    expect(favorites?.name).toBe('Favorites');
    if (favorites === undefined) return;

    // Favorites cannot be deleted -> 409 favorites_not_deletable.
    const deleteFav = await h.app.inject({
      method: 'DELETE',
      url: `/api/watchlists/${favorites.id}?revision=${favorites.revision}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(deleteFav.statusCode).toBe(409);
    expect(Problem.parse(deleteFav.json()).code).toBe('favorites_not_deletable');

    // Favorites CAN be renamed, and collapsing whitespace in the name works.
    await h.clock.advance(5_000);
    const renameFav = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${favorites.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: favorites.revision, name: '  Starred   Markets  ' },
    });
    expect(renameFav.statusCode).toBe(200);
    const renamedFav = Watchlist.parse(renameFav.json());
    expect(renamedFav.name).toBe('Starred Markets');
    expect(renamedFav.revision).toBe(1);
    expect(renamedFav.updatedAt).toBe(favorites.createdAt + 5_000);

    // Display-only change bumps revision but does NOT touch updatedAt.
    await h.clock.advance(5_000);
    const displayOnly = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${favorites.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: renamedFav.revision,
        display: {
          columns: ['last', 'volume'],
          sort: { key: 'symbol', ascending: true },
          showsDescription: false,
          showsChart: false,
        },
      },
    });
    expect(displayOnly.statusCode).toBe(200);
    const updatedDisplay = Watchlist.parse(displayOnly.json());
    expect(updatedDisplay.revision).toBe(2);
    expect(updatedDisplay.updatedAt).toBe(renamedFav.updatedAt);

    // Stale revision on PATCH -> 409 revision_conflict with current revision.
    const stalePatch = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${favorites.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, name: 'Stale' },
    });
    expect(stalePatch.statusCode).toBe(409);
    const conflict = Problem.parse(stalePatch.json());
    expect(conflict.code).toBe('revision_conflict');
    expect(conflict.revision).toBe(2);

    // Create a second list.
    const createdRes = await h.app.inject({
      method: 'POST',
      url: '/api/watchlists',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'Majors' },
    });
    expect(createdRes.statusCode).toBe(200);
    const majors = Watchlist.parse(createdRes.json());
    expect(majors.isFavorites).toBe(false);
    expect(majors.revision).toBe(0);

    // GET single list works; missing list -> 404.
    const getRes = await h.app.inject({
      method: 'GET',
      url: `/api/watchlists/${majors.id}`,
      headers: { cookie: h.cookie },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toEqual(majors);

    const missingRes = await h.app.inject({
      method: 'GET',
      url: '/api/watchlists/does-not-exist',
      headers: { cookie: h.cookie },
    });
    expect(missingRes.statusCode).toBe(404);
    expect(Problem.parse(missingRes.json()).code).toBe('not_found');

    // Duplicate Favorites -> copy has isFavorites: false and fresh row ids.
    const withEntry = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${favorites.id}/entries`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: updatedDisplay.revision,
        entry: {
          kind: 'market',
          market: { source: 'binance', symbol: 'BTCUSDT' },
          name: 'Bitcoin',
          label: 'BTC',
        },
      },
    });
    expect(withEntry.statusCode).toBe(200);
    const favWithEntry = Watchlist.parse(withEntry.json());

    const dupRes = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${favorites.id}/duplicate`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'Backup' },
    });
    expect(dupRes.statusCode).toBe(200);
    const duplicated = Watchlist.parse(dupRes.json());
    expect(duplicated.isFavorites).toBe(false);
    expect(duplicated.name).toBe('Backup');
    expect(duplicated.entries).toHaveLength(1);
    expect(duplicated.entries[0]?.id).not.toBe(favWithEntry.entries[0]?.id);

    // Stale revision on DELETE -> 409 revision_conflict; matching revision -> 204.
    const bumpMajors = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${majors.id}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, name: 'Majors v2' },
    });
    expect(bumpMajors.statusCode).toBe(200);

    const staleDel = await h.app.inject({
      method: 'DELETE',
      url: `/api/watchlists/${majors.id}?revision=0`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(staleDel.statusCode).toBe(409);
    expect(Problem.parse(staleDel.json())).toMatchObject({
      code: 'revision_conflict',
      revision: 1,
    });

    const delOk = await h.app.inject({
      method: 'DELETE',
      url: `/api/watchlists/${majors.id}?revision=1`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(delOk.statusCode).toBe(204);
  });

  it('adds, updates, reorders, deduplicates by marketKey, and removes entries with revision checks', async () => {
    const h = await createWatchlistHarness();
    const createRes = await h.app.inject({
      method: 'POST',
      url: '/api/watchlists',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'Desk' },
    });
    let list = Watchlist.parse(createRes.json());

    // Add a market (BTCUSDT on Binance).
    const addBtc = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/entries`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: list.revision,
        entry: {
          kind: 'market',
          market: { source: 'binance', symbol: 'BTCUSDT' },
          name: 'Bitcoin',
          label: 'BTC',
        },
      },
    });
    expect(addBtc.statusCode).toBe(200);
    list = Watchlist.parse(addBtc.json());
    const btcEntryId = list.entries[0]?.id ?? '';

    // Alias of the same market (`BTC` on Binance) is refused as 409 watchlist_duplicate_market.
    const addAlias = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/entries`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: list.revision,
        entry: {
          kind: 'market',
          market: { source: 'binance', symbol: 'BTC' },
          name: 'Bitcoin Alias',
        },
      },
    });
    expect(addAlias.statusCode).toBe(409);
    expect(Problem.parse(addAlias.json()).code).toBe('watchlist_duplicate_market');

    // Add a section before BTC, then add ETH at the end.
    const addSec = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/entries`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: list.revision,
        entry: { kind: 'section', title: 'Core' },
        before: btcEntryId,
      },
    });
    expect(addSec.statusCode).toBe(200);
    list = Watchlist.parse(addSec.json());
    expect(list.entries.map((e) => e.kind)).toEqual(['section', 'market']);
    const secEntryId = list.entries[0]?.id ?? '';

    const addEth = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/entries`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: {
        revision: list.revision,
        entry: {
          kind: 'market',
          market: { source: 'binance', symbol: 'ETHUSDT' },
          name: 'Ethereum',
        },
      },
    });
    list = Watchlist.parse(addEth.json());
    const ethEntryId = list.entries[2]?.id ?? '';

    // Update market note, then clear it with null.
    const setNote = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${list.id}/entries/${btcEntryId}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, change: { kind: 'market', note: 'Breakout watch' } },
    });
    expect(setNote.statusCode).toBe(200);
    list = Watchlist.parse(setNote.json());
    expect(list.entries[1]).toMatchObject({ kind: 'market', note: 'Breakout watch' });

    const clearNote = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${list.id}/entries/${btcEntryId}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, change: { kind: 'market', note: null } },
    });
    expect(clearNote.statusCode).toBe(200);
    list = Watchlist.parse(clearNote.json());
    expect(list.entries[1]?.kind === 'market' ? list.entries[1].note : 'bad').toBeUndefined();

    // Kind mismatch on PATCH entry -> 400 invalid_request.
    const mismatch = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${list.id}/entries/${btcEntryId}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, change: { kind: 'section', collapsed: true } },
    });
    expect(mismatch.statusCode).toBe(400);
    expect(Problem.parse(mismatch.json()).code).toBe('invalid_request');

    // Collapse section does not change updatedAt; rename section does.
    const updatedBeforeCollapse = list.updatedAt;
    await h.clock.advance(2_000);
    const collapseSec = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${list.id}/entries/${secEntryId}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, change: { kind: 'section', collapsed: true } },
    });
    expect(collapseSec.statusCode).toBe(200);
    list = Watchlist.parse(collapseSec.json());
    expect(list.updatedAt).toBe(updatedBeforeCollapse);

    await h.clock.advance(2_000);
    const renameSec = await h.app.inject({
      method: 'PATCH',
      url: `/api/watchlists/${list.id}/entries/${secEntryId}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, change: { kind: 'section', title: 'Layer 1' } },
    });
    expect(renameSec.statusCode).toBe(200);
    list = Watchlist.parse(renameSec.json());
    expect(list.updatedAt).toBe(updatedBeforeCollapse + 4_000);

    // Reorder: move ETH before BTC.
    const reorderRes = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/reorder`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list.revision, entryIds: [ethEntryId], before: btcEntryId },
    });
    expect(reorderRes.statusCode).toBe(200);
    list = Watchlist.parse(reorderRes.json());
    expect(list.entries.map((e) => e.id)).toEqual([secEntryId, ethEntryId, btcEntryId]);

    // Stale revision on reorder -> 409 revision_conflict.
    const staleReorder = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list.id}/reorder`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, entryIds: [btcEntryId] },
    });
    expect(staleReorder.statusCode).toBe(409);
    expect(Problem.parse(staleReorder.json())).toMatchObject({
      code: 'revision_conflict',
      revision: list.revision,
    });

    // Remove section header: its markets remain!
    const removeSec = await h.app.inject({
      method: 'DELETE',
      url: `/api/watchlists/${list.id}/entries/${secEntryId}?revision=${list.revision}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(removeSec.statusCode).toBe(200);
    list = Watchlist.parse(removeSec.json());
    expect(list.entries.map((e) => e.id)).toEqual([ethEntryId, btcEntryId]);

    // Remove market entry.
    const removeEth = await h.app.inject({
      method: 'DELETE',
      url: `/api/watchlists/${list.id}/entries/${ethEntryId}?revision=${list.revision}`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(removeEth.statusCode).toBe(200);
    list = Watchlist.parse(removeEth.json());
    expect(list.entries.map((e) => e.id)).toEqual([btcEntryId]);
  });

  it('round-trips watchlist text through import and export, reporting duplicates and skipped lines', async () => {
    const h = await createWatchlistHarness();
    const list1 = Watchlist.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/watchlists',
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { name: 'My / Crypto: List' },
        })
      ).json(),
    );

    const text = [
      '###Spot Majors',
      'BINANCE:BTCUSDT',
      'COINBASE:ETH-USD',
      'KRAKEN:XBT/USD',
      'BINANCE:BTC', // alias duplicate of BINANCE:BTCUSDT
      'KUCOIN:SOLUSDT', // unsupported exchange -> skipped
      '###Predictions',
      'POLYMARKET:will-btc-hit-200k|Will BTC hit 200k?',
    ].join('\n');

    const importedRes = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list1.id}/import`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: list1.revision, text },
    });
    expect(importedRes.statusCode).toBe(200);
    const imported = WatchlistImportResult.parse(importedRes.json());
    expect(imported.report.added).toBe(4);
    expect(imported.report.sectionsAdded).toBe(2);
    expect(imported.report.duplicates).toBe(1);
    expect(imported.report.skipped).toHaveLength(1);
    expect(imported.report.skipped[0]?.line).toBe(6);

    // Export as text and verify safe file name.
    const exportedRes = await h.app.inject({
      method: 'GET',
      url: `/api/watchlists/${list1.id}/export`,
      headers: { cookie: h.cookie },
    });
    expect(exportedRes.statusCode).toBe(200);
    const exported = TextFile.parse(exportedRes.json());
    expect(exported.fileName).toBe('My Crypto List.txt');
    expect(exported.text).toBe(
      [
        '###Spot Majors',
        'BINANCE:BTCUSDT',
        'COINBASE:ETH-USD',
        'KRAKEN:BTC/USD',
        '###Predictions',
        'POLYMARKET:will-btc-hit-200k|Will BTC hit 200k?',
      ].join('\n'),
    );

    // Round-trip: import the exported text into a fresh list and re-export -> identical text.
    const list2 = Watchlist.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/watchlists',
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { name: 'RoundTrip' },
        })
      ).json(),
    );
    const reimport = WatchlistImportResult.parse(
      (
        await h.app.inject({
          method: 'POST',
          url: `/api/watchlists/${list2.id}/import`,
          headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
          payload: { revision: list2.revision, text: exported.text },
        })
      ).json(),
    );
    expect(reimport.report).toMatchObject({
      added: 4,
      sectionsAdded: 2,
      duplicates: 0,
      skipped: [],
      skippedNotShown: 0,
      truncated: false,
    });

    const reexport = TextFile.parse(
      (
        await h.app.inject({
          method: 'GET',
          url: `/api/watchlists/${list2.id}/export`,
          headers: { cookie: h.cookie },
        })
      ).json(),
    );
    expect(reexport.text).toBe(exported.text);

    // Stale revision on import -> 409 revision_conflict.
    const staleImport = await h.app.inject({
      method: 'POST',
      url: `/api/watchlists/${list2.id}/import`,
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { revision: 0, text: 'BINANCE:SOLUSDT' },
    });
    expect(staleImport.statusCode).toBe(409);
    expect(Problem.parse(staleImport.json())).toMatchObject({
      code: 'revision_conflict',
      revision: 1,
    });
  });

  it('sets, replaces via canonical market aliases, and clears market flags', async () => {
    const h = await createWatchlistHarness();

    const emptyFlags = await h.app.inject({
      method: 'GET',
      url: '/api/watchlist-flags',
      headers: { cookie: h.cookie },
    });
    expect(emptyFlags.statusCode).toBe(200);
    expect(MarketFlags.parse(emptyFlags.json())).toEqual({ revision: 0, flags: [] });

    // Set flag using non-canonical alias `btc` on Binance -> stored as canonical `BTCUSDT`.
    const setRed = await h.app.inject({
      method: 'PUT',
      url: '/api/watchlist-flags',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { market: { source: 'binance', symbol: 'btc' }, color: 'red' },
    });
    expect(setRed.statusCode).toBe(200);
    expect(MarketFlags.parse(setRed.json())).toEqual({
      revision: 1,
      flags: [{ market: { source: 'binance', symbol: 'BTCUSDT' }, color: 'red' }],
    });

    // Replace with green via `BTC/USDT` alias -> updates the same entry, does not duplicate.
    const setGreen = await h.app.inject({
      method: 'PUT',
      url: '/api/watchlist-flags',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { market: { source: 'binance', symbol: 'BTC/USDT' }, color: 'green' },
    });
    expect(setGreen.statusCode).toBe(200);
    expect(MarketFlags.parse(setGreen.json())).toEqual({
      revision: 2,
      flags: [{ market: { source: 'binance', symbol: 'BTCUSDT' }, color: 'green' }],
    });

    // Clear via `btcusdt` alias -> removes it.
    const cleared = await h.app.inject({
      method: 'DELETE',
      url: '/api/watchlist-flags?source=binance&symbol=btcusdt',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(cleared.statusCode).toBe(200);
    expect(MarketFlags.parse(cleared.json())).toEqual({ revision: 3, flags: [] });

    // Clearing an unflagged market is a no-op (keeps revision 3).
    const clearedAgain = await h.app.inject({
      method: 'DELETE',
      url: '/api/watchlist-flags?source=binance&symbol=BTCUSDT',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
    });
    expect(clearedAgain.statusCode).toBe(200);
    expect(MarketFlags.parse(clearedAgain.json())).toEqual({ revision: 3, flags: [] });
  });

  it('enforces MAX_WATCHLISTS limit with 409 too_many_watchlists', async () => {
    const h = await createWatchlistHarness();

    // Seed Favorites + MAX_WATCHLISTS - 1 lists directly in the repository for speed.
    const listRes = await h.app.inject({
      method: 'GET',
      url: '/api/watchlists',
      headers: { cookie: h.cookie },
    });
    const fav = WatchlistList.parse(listRes.json()).watchlists[0];
    if (fav === undefined) return;
    const { id: _id, revision: _rev, ...template } = fav;
    for (let i = 1; i < MAX_WATCHLISTS; i += 1) {
      const inserted = h.store.watchlists.insert({
        ...template,
        name: `List ${i}`,
        isFavorites: false,
      });
      expect(inserted.ok).toBe(true);
    }

    const overflow = await h.app.inject({
      method: 'POST',
      url: '/api/watchlists',
      headers: { ...ORIGIN_HEADERS, cookie: h.cookie },
      payload: { name: 'One Too Many' },
    });
    expect(overflow.statusCode).toBe(409);
    expect(Problem.parse(overflow.json()).code).toBe('too_many_watchlists');
  });
});
