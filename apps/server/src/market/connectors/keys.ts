// Write-only provider API keys sealed in the server's SecretVault (Alpaca, CoinMarketCap, Kalshi).
// Secrets are encrypted at rest via `vault.seal`, never returned by GET endpoints, and verified
// through provider-specific test-connection calls.
import type {
  AlpacaKeys,
  CoinMarketCapKey,
  KalshiKeys,
  ProviderKeys,
  ProviderKeyTest,
} from '@md/protocol/market';
import {
  isValidKalshiPrivateKey,
  type KalshiCredentials,
  testKalshiCredentials,
} from '@md/providers/kalshi';
import type { FetchLike } from '@md/providers/shared';
import type { Clock } from '../../contracts/clock.ts';
import type { KeyedProvider, SettingsRepository } from '../../contracts/repositories/settings.ts';
import type { SecretVault } from '../../secrets/index.ts';

export interface ProviderKeyServiceOptions {
  readonly settings: Pick<SettingsRepository, 'providerKey' | 'saveProviderKey'>;
  readonly vault: Pick<SecretVault, 'seal' | 'open'>;
  readonly clock: Clock;
  readonly fetch?: FetchLike;
  /** Invoked whenever Kalshi credentials are saved or removed so live WS switches immediately. */
  readonly onKalshiChanged?: () => void;
}

export interface ProviderKeyService {
  /** Write-only status of every keyed provider (never returns secret material). */
  states(): ProviderKeys;
  /** Whether `provider` currently has saved credentials. */
  isConfigured(provider: KeyedProvider): boolean;
  /** Decrypts saved Kalshi credentials for live WS signing, or `undefined` when not configured. */
  getKalshiCredentials(): KalshiCredentials | undefined;
  setAlpaca(keys: AlpacaKeys): ProviderKeys;
  removeAlpaca(): ProviderKeys;
  testAlpaca(): Promise<ProviderKeyTest>;
  setCoinMarketCap(keys: CoinMarketCapKey): ProviderKeys;
  removeCoinMarketCap(): ProviderKeys;
  testCoinMarketCap(): Promise<ProviderKeyTest>;
  setKalshi(
    keys: KalshiKeys,
  ):
    | { readonly ok: true; readonly keys: ProviderKeys }
    | { readonly ok: false; readonly detail: string };
  removeKalshi(): ProviderKeys;
  testKalshi(): Promise<ProviderKeyTest>;
}

const ALPACA_TEST_URL = 'https://paper-api.alpaca.markets/v2/account';
const CMC_TEST_URL = 'https://pro-api.coinmarketcap.com/v1/key/info';

export function createProviderKeyService(options: ProviderKeyServiceOptions): ProviderKeyService {
  const { settings, vault, clock } = options;
  const transport: FetchLike = options.fetch ?? globalThis.fetch;

  let kalshiCacheLoaded = false;
  let kalshiCache: KalshiCredentials | undefined;

  const openPayload = <T>(provider: KeyedProvider): T | undefined => {
    const sealed = settings.providerKey(provider);
    if (sealed === undefined) return undefined;
    const opened = vault.open(sealed);
    if (typeof opened !== 'string') return undefined;
    try {
      return JSON.parse(opened) as T;
    } catch {
      return undefined;
    }
  };

  const stateOf = (provider: KeyedProvider) => ({
    isSet: settings.providerKey(provider) !== undefined,
  });

  const states = (): ProviderKeys => ({
    alpaca: stateOf('alpaca'),
    coin_market_cap: stateOf('coin_market_cap'),
    kalshi: stateOf('kalshi'),
  });

  const saveSecret = (provider: KeyedProvider, payload: unknown): void => {
    const sealed = vault.seal(JSON.stringify(payload));
    settings.saveProviderKey(provider, sealed);
  };

  const getKalshiCredentials = (): KalshiCredentials | undefined => {
    if (!kalshiCacheLoaded) {
      const payload = openPayload<{ keyId?: string; privateKey?: string }>('kalshi');
      if (
        payload !== undefined &&
        typeof payload.keyId === 'string' &&
        typeof payload.privateKey === 'string'
      ) {
        kalshiCache = { keyId: payload.keyId, privateKeyPem: payload.privateKey };
      } else {
        kalshiCache = undefined;
      }
      kalshiCacheLoaded = true;
    }
    return kalshiCache;
  };

  return {
    states,

    isConfigured(provider) {
      return settings.providerKey(provider) !== undefined;
    },

    getKalshiCredentials,

    setAlpaca(keys) {
      saveSecret('alpaca', { keyId: keys.keyId, secretKey: keys.secretKey });
      return states();
    },

    removeAlpaca() {
      settings.saveProviderKey('alpaca', null);
      return states();
    },

    async testAlpaca(): Promise<ProviderKeyTest> {
      const creds = openPayload<{ keyId?: string; secretKey?: string }>('alpaca');
      if (creds === undefined || !creds.keyId || !creds.secretKey) {
        return {
          ok: false,
          kind: 'missing_key',
          message: 'Save your Alpaca key ID and secret first.',
        };
      }
      try {
        const res = await transport(ALPACA_TEST_URL, {
          method: 'GET',
          headers: {
            'APCA-API-KEY-ID': creds.keyId,
            'APCA-API-SECRET-KEY': creds.secretKey,
          },
        });
        if (res.ok) return { ok: true };
        if (res.status === 401 || res.status === 403) {
          return { ok: false, kind: 'missing_key', message: 'Alpaca rejected those credentials.' };
        }
        return { ok: false, kind: 'network', message: `Alpaca returned HTTP ${res.status}.` };
      } catch (error) {
        return {
          ok: false,
          kind: 'network',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    setCoinMarketCap(keys) {
      saveSecret('coin_market_cap', { apiKey: keys.apiKey });
      return states();
    },

    removeCoinMarketCap() {
      settings.saveProviderKey('coin_market_cap', null);
      return states();
    },

    async testCoinMarketCap(): Promise<ProviderKeyTest> {
      const creds = openPayload<{ apiKey?: string }>('coin_market_cap');
      if (creds === undefined || !creds.apiKey) {
        return {
          ok: false,
          kind: 'missing_key',
          message: 'Save your CoinMarketCap API key first.',
        };
      }
      try {
        const res = await transport(CMC_TEST_URL, {
          method: 'GET',
          headers: { 'X-CMC_PRO_API_KEY': creds.apiKey },
        });
        if (res.ok) return { ok: true };
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            kind: 'missing_key',
            message: 'CoinMarketCap rejected that API key.',
          };
        }
        return {
          ok: false,
          kind: 'network',
          message: `CoinMarketCap returned HTTP ${res.status}.`,
        };
      } catch (error) {
        return {
          ok: false,
          kind: 'network',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    setKalshi(keys) {
      if (!isValidKalshiPrivateKey(keys.privateKey)) {
        return {
          ok: false,
          detail: 'Kalshi private key must be a valid RSA or Ed25519 PEM private key.',
        };
      }
      saveSecret('kalshi', { keyId: keys.keyId, privateKey: keys.privateKey });
      kalshiCache = { keyId: keys.keyId, privateKeyPem: keys.privateKey };
      kalshiCacheLoaded = true;
      options.onKalshiChanged?.();
      return { ok: true, keys: states() };
    },

    removeKalshi() {
      settings.saveProviderKey('kalshi', null);
      kalshiCache = undefined;
      kalshiCacheLoaded = true;
      options.onKalshiChanged?.();
      return states();
    },

    async testKalshi(): Promise<ProviderKeyTest> {
      const creds = getKalshiCredentials();
      if (creds === undefined) {
        return {
          ok: false,
          kind: 'missing_key',
          message: 'Save your Kalshi key ID and private key first.',
        };
      }
      const res = await testKalshiCredentials(creds, { fetch: transport, clock });
      if (res.ok) return { ok: true };
      return {
        ok: false,
        kind: res.kind,
        message: res.message,
      };
    },
  };
}
