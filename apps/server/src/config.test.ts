import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MARKET_SOURCES } from './compose/providers.ts';
import { DEFAULT_MARKET_CONFIG, loadConfig } from './config.ts';

const cwd = process.cwd();

describe('loadConfig: the data folder', () => {
  const home = join(tmpdir(), 'md-home');

  it('keeps the data in md-data in the home folder when MD_DATA_DIR is not set', () => {
    const loaded = loadConfig({}, cwd, home);
    expect(loaded.ok && loaded.config.dataDir).toBe(join(home, 'md-data'));
  });

  it('takes the home folder from the system by default, on every platform', () => {
    const loaded = loadConfig({}, cwd);
    expect(loaded.ok && loaded.config.dataDir).toBe(join(homedir(), 'md-data'));
  });

  it('takes MD_DATA_DIR as given, and a relative one from the folder the server starts in', () => {
    const elsewhere = join(tmpdir(), 'md-elsewhere');
    const absolute = loadConfig({ MD_DATA_DIR: elsewhere }, cwd, home);
    expect(absolute.ok && absolute.config.dataDir).toBe(elsewhere);
    const relative = loadConfig({ MD_DATA_DIR: join('here', 'data') }, cwd, home);
    expect(relative.ok && relative.config.dataDir).toBe(resolve(cwd, 'here', 'data'));
  });
});

describe('loadConfig: market data', () => {
  it('serves every exchange and no fixture by default', () => {
    const loaded = loadConfig({}, cwd);
    expect(loaded.ok && loaded.config.market).toEqual(DEFAULT_MARKET_CONFIG);
    expect(DEFAULT_MARKET_CONFIG).toEqual({ fixture: false, disabledProviders: [] });
  });

  it('reads MD_MARKET_FIXTURE as a boolean', () => {
    for (const [raw, fixture] of [
      ['1', true],
      ['yes', true],
      [' TRUE ', true],
      ['0', false],
      ['no', false],
    ] as const) {
      const loaded = loadConfig({ MD_MARKET_FIXTURE: raw }, cwd);
      expect(loaded.ok && loaded.config.market?.fixture).toBe(fixture);
    }
    const bad = loadConfig({ MD_MARKET_FIXTURE: 'sometimes' }, cwd);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error.issues[0]?.field).toBe('MD_MARKET_FIXTURE');
  });

  it('reads MD_DISABLED_PROVIDERS as source ids, in search order, or all', () => {
    const some = loadConfig({ MD_DISABLED_PROVIDERS: ' COIN_GECKO, ,mexc,binance' }, cwd);
    expect(some.ok && some.config.market?.disabledProviders).toEqual([
      'binance',
      'mexc',
      'coin_gecko',
    ]);
    const all = loadConfig({ MD_DISABLED_PROVIDERS: 'all' }, cwd);
    expect(all.ok && all.config.market?.disabledProviders).toEqual([...MARKET_SOURCES]);
    const none = loadConfig({ MD_DISABLED_PROVIDERS: '' }, cwd);
    expect(none.ok && none.config.market?.disabledProviders).toEqual([]);
  });

  it('reads MD_WEBHOOK_PRIVATE_ADDRESSES as addresses and networks, none by default', () => {
    const networks = (raw?: string) => {
      const loaded = loadConfig(
        raw === undefined ? {} : { MD_WEBHOOK_PRIVATE_ADDRESSES: raw },
        cwd,
      );
      return loaded.ok ? loaded.config.webhookPrivateAddresses : loaded.error.issues;
    };
    expect(networks()).toEqual([]);
    expect(networks('')).toEqual([]);
    expect(networks(' 127.0.0.1, ,192.168.1.0/24,fd00::/8 ')).toEqual([
      '127.0.0.1',
      '192.168.1.0/24',
      'fd00::/8',
    ]);
    expect(networks('127.0.0.1,bridge.lan,10.0.0.0/33')).toEqual([
      {
        field: 'MD_WEBHOOK_PRIVATE_ADDRESSES',
        message: expect.stringContaining('"bridge.lan", "10.0.0.0/33"'),
      },
    ]);
  });

  it('refuses a provider it does not know, naming it and the ones it does', () => {
    const bad = loadConfig({ MD_DISABLED_PROVIDERS: 'kraken,coingecko' }, cwd);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error.kind).toBe('invalid_config');
    expect(bad.error.issues).toHaveLength(1);
    expect(bad.error.issues[0]?.field).toBe('MD_DISABLED_PROVIDERS');
    expect(bad.error.issues[0]?.message).toContain('"coingecko"');
    expect(bad.error.issues[0]?.message).toContain('coin_gecko');
  });
});
