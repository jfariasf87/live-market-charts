// Ported from DegenView src/service/market/catalog.rs (GPL-3.0-only).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { otherError, type ProviderResult } from '@md/providers/provider';
import { afterEach, describe, expect, it } from 'vitest';
import { ManualClock } from '../../contracts/testing/clock.ts';
import { RecordingLogger } from '../../contracts/testing/logger.ts';
import { openCandleCache } from '../../db/cache.ts';
import {
  CACHE_MIGRATIONS,
  Catalog,
  type CatalogStore,
  MemoryCatalogStore,
  SqliteCatalogStore,
} from './catalog.ts';

const HOUR = 3_600_000;
const revive = (items: readonly unknown[]): readonly string[] | undefined =>
  items.every((item) => typeof item === 'string') ? (items as string[]) : undefined;

/** DegenView's `Fixture`: a shared store (the disk), a clock, and a count of downloads. */
class Fixture {
  readonly store = new MemoryCatalogStore();
  readonly clock = new ManualClock(1_000 * 86_400_000);
  downloads = 0;

  /** A `Catalog` with empty memory over the shared store: a restart. */
  launch(store: CatalogStore = this.store): Catalog<string> {
    return new Catalog('binance', this.clock, revive, store);
  }

  download(result: ProviderResult<string[]>): () => Promise<ProviderResult<string[]>> {
    return async () => {
      this.downloads += 1;
      return result;
    };
  }
}

const ok = (items: string[]): ProviderResult<string[]> => ({ ok: true, value: items });
const offline = (): ProviderResult<string[]> => ({
  ok: false,
  error: otherError('binance', 'offline'),
});

async function items(catalog: Catalog<string>, download: () => Promise<ProviderResult<string[]>>) {
  const result = await catalog.get(download);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('a provider catalog', () => {
  it('the_list_is_downloaded_once_however_often_it_is_searched', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    for (let search = 0; search < 5; search += 1) {
      expect(await items(catalog, fixture.download(ok(['BTCUSDT', 'ETHUSDT'])))).toHaveLength(2);
    }
    expect(fixture.downloads).toBe(1);
  });

  it('concurrent searches share one download', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const download = fixture.download(ok(['BTCUSDT']));
    const answers = await Promise.all([
      catalog.get(download),
      catalog.get(download),
      catalog.get(download),
    ]);
    expect(answers.every((answer) => answer.ok)).toBe(true);
    expect(fixture.downloads).toBe(1);
  });

  it('a_relaunch_starts_from_the_persisted_list', async () => {
    const fixture = new Fixture();
    await items(fixture.launch(), fixture.download(ok(['BTCUSDT'])));
    const relaunched = fixture.launch();
    expect(await items(relaunched, fixture.download(offline()))).toEqual(['BTCUSDT']);
    expect(fixture.downloads).toBe(1);
  });

  it('a_list_past_its_ttl_is_downloaded_again', async () => {
    const fixture = new Fixture();
    await items(fixture.launch(), fixture.download(ok(['OLD'])));
    await fixture.clock.advance(25 * HOUR);
    expect(await items(fixture.launch(), fixture.download(ok(['NEW'])))).toEqual(['NEW']);
    expect(fixture.downloads).toBe(2);
  });

  it('a_failed_refresh_serves_the_stale_list_and_backs_off', async () => {
    const fixture = new Fixture();
    await items(fixture.launch(), fixture.download(ok(['OLD'])));
    await fixture.clock.advance(25 * HOUR);
    const catalog = fixture.launch();
    for (let search = 0; search < 4; search += 1) {
      expect(await items(catalog, fixture.download(offline()))).toEqual(['OLD']);
    }
    expect(fixture.downloads, 'one failed attempt, then the back-off').toBe(2);
  });

  it('with_nothing_cached_a_failure_is_an_error_and_is_retried', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const failed = await catalog.get(fixture.download(offline()));
    expect(failed).toEqual({ ok: false, error: otherError('binance', 'offline') });
    expect(await items(catalog, fixture.download(ok(['BTCUSDT'])))).toHaveLength(1);
    expect(fixture.downloads).toBe(2);
  });

  it('an_empty_list_is_neither_trusted_nor_persisted', async () => {
    const fixture = new Fixture();
    expect((await fixture.launch().get(fixture.download(ok([])))).ok).toBe(false);
    expect(await items(fixture.launch(), fixture.download(ok(['A'])))).toHaveLength(1);
  });

  it('clearing_memory_makes_the_next_search_reload', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    await items(catalog, fixture.download(ok(['A'])));
    catalog.clearMemory();
    // Still in the store, so no download.
    await items(catalog, fixture.download(offline()));
    expect(fixture.downloads).toBe(1);
  });
});

describe('catalogs in the cache database', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function openCache(path: string) {
    const opened = openCandleCache(path, CACHE_MIGRATIONS, new RecordingLogger());
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    return opened.database;
  }

  it('a list survives a restart of the server, and a row that does not read is no list', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'md-catalog-'));
    dirs.push(dir);
    const path = join(dir, 'candles.sqlite');
    const fixture = new Fixture();
    const first = openCache(path);
    await items(
      fixture.launch(new SqliteCatalogStore(first)),
      fixture.download(ok(['BTCUSDT', 'ETHUSDT'])),
    );
    first.close();

    const reopened = openCache(path);
    const store = new SqliteCatalogStore(reopened);
    expect(await items(fixture.launch(store), fixture.download(offline()))).toEqual([
      'BTCUSDT',
      'ETHUSDT',
    ]);
    expect(fixture.downloads).toBe(1);
    reopened.run("UPDATE market_catalog SET items = '{not json' WHERE namespace = 'binance'");
    expect(store.load('binance')).toBeUndefined();
    reopened.close();
  });
});
