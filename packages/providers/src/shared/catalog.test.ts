// Ported from DegenView src/service/market/catalog.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { otherError, type ProviderResult } from '../provider/index.ts';
import { Catalog, MemoryCatalogStore } from './catalog.ts';
import { ManualClock } from './clock.ts';

interface Pair {
  readonly symbol: string;
}

function pairs(names: readonly string[]): Pair[] {
  return names.map((symbol) => ({ symbol }));
}

class Fixture {
  readonly clock: ManualClock;
  readonly store: MemoryCatalogStore<Pair>;
  downloads = 0;

  constructor() {
    this.clock = new ManualClock(1_000 * 86_400_000);
    this.store = new MemoryCatalogStore<Pair>(this.clock);
  }

  /** A fresh `Catalog` with empty memory over the shared persisted store: a relaunch. */
  launch(): Catalog<Pair> {
    return new Catalog<Pair>({
      source: 'binance',
      namespace: 'catalog_test',
      clock: this.clock,
      store: this.store,
    });
  }

  download(
    result: ProviderResult<readonly Pair[]>,
  ): () => Promise<ProviderResult<readonly Pair[]>> {
    return async () => {
      this.downloads += 1;
      return result;
    };
  }
}

describe('catalog (ported from service/market/catalog.rs)', () => {
  it('the_list_is_downloaded_once_however_often_it_is_searched', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    for (let i = 0; i < 5; i += 1) {
      const res = await catalog.get(
        fixture.download({ ok: true, value: pairs(['BTCUSDT', 'ETHUSDT']) }),
      );
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.value).toHaveLength(2);
    }
    expect(fixture.downloads).toBe(1);
  });

  it('a_relaunch_starts_from_the_persisted_list', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const first = await catalog.get(fixture.download({ ok: true, value: pairs(['BTCUSDT']) }));
    expect(first.ok).toBe(true);

    const relaunched = fixture.launch();
    const res = await relaunched.get(
      fixture.download({ ok: false, error: otherError('binance', 'must not be asked') }),
    );
    expect(res).toEqual({ ok: true, value: pairs(['BTCUSDT']) });
    expect(fixture.downloads).toBe(1);
  });

  it('a_list_past_its_ttl_is_downloaded_again', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    await catalog.get(fixture.download({ ok: true, value: pairs(['OLD']) }));
    await fixture.clock.advance(25 * 3_600_000);

    const relaunched = fixture.launch();
    const res = await relaunched.get(fixture.download({ ok: true, value: pairs(['NEW']) }));
    expect(res).toEqual({ ok: true, value: pairs(['NEW']) });
    expect(fixture.downloads).toBe(2);
  });

  it('a_failed_refresh_serves_the_stale_list_and_backs_off', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    await catalog.get(fixture.download({ ok: true, value: pairs(['OLD']) }));
    await fixture.clock.advance(25 * 3_600_000);

    const relaunched = fixture.launch();
    for (let i = 0; i < 4; i += 1) {
      const res = await relaunched.get(
        fixture.download({ ok: false, error: otherError('binance', 'offline') }),
      );
      expect(res).toEqual({ ok: true, value: pairs(['OLD']) });
    }
    expect(fixture.downloads).toBe(2);
  });

  it('with_nothing_cached_a_failure_is_an_error_and_is_retried', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const failed = await catalog.get(
      fixture.download({ ok: false, error: otherError('binance', 'offline') }),
    );
    expect(failed).toEqual({ ok: false, error: otherError('binance', 'offline') });

    const recovered = await catalog.get(fixture.download({ ok: true, value: pairs(['BTCUSDT']) }));
    expect(recovered.ok).toBe(true);
    if (recovered.ok) expect(recovered.value).toHaveLength(1);
    expect(fixture.downloads).toBe(2);
  });

  it('an_empty_list_is_neither_trusted_nor_persisted', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const empty = await catalog.get(fixture.download({ ok: true, value: [] }));
    expect(empty.ok).toBe(false);

    const relaunched = fixture.launch();
    const res = await relaunched.get(fixture.download({ ok: true, value: pairs(['A']) }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toHaveLength(1);
  });

  it('clearing_memory_makes_the_next_search_reload', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    await catalog.get(fixture.download({ ok: true, value: pairs(['A']) }));
    catalog.clearMemory();
    // Still in the backing store, so no download.
    const res = await catalog.get(
      fixture.download({ ok: false, error: otherError('binance', 'not asked') }),
    );
    expect(res).toEqual({ ok: true, value: pairs(['A']) });
    expect(fixture.downloads).toBe(1);
  });

  it('deduplicates concurrent downloads and lets one waiter abort without failing another', async () => {
    const fixture = new Fixture();
    const catalog = fixture.launch();
    const abortFirst = new AbortController();

    const download = async (): Promise<ProviderResult<readonly Pair[]>> => {
      fixture.downloads += 1;
      await fixture.clock.sleep(100);
      return { ok: true, value: pairs(['BTCUSDT']) };
    };

    const p1 = catalog.get(download, abortFirst.signal);
    const p2 = catalog.get(download);

    abortFirst.abort(new Error('caller 1 gone'));
    await expect(p1).rejects.toThrow('caller 1 gone');

    await fixture.clock.advance(100);
    expect(await p2).toEqual({ ok: true, value: pairs(['BTCUSDT']) });
    expect(fixture.downloads).toBe(1);
  });
});
