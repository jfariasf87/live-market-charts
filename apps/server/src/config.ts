// Server configuration loaded from environment variables and validated with zod.
//
// - `MD_DATA_DIR`, `MD_HOST`, `MD_PORT`, `MD_TRUST_PROXY`, `MD_WEB_ROOT`, `MD_LOG_LEVEL`: S-02.
//   Without `MD_DATA_DIR`, the data lives in `md-data` in the home folder on every platform, where
//   the start scripts (`start-dashboard.bat`, `start-dashboard.sh`) put it too.
//   `MD_TRUST_PROXY` is `true` for the one proxy in front of the server, or the number of proxy
//   hops to trust (S4); only those hops' forwarding headers are read.
// - `MD_MARKET_FIXTURE` (off by default): serve market data from the deterministic fixture provider
//   (as Binance, `BTCUSDT`, `ETHUSDT`, `SOLUSDT`) instead of the exchanges, so nothing reaches the
//   network: end-to-end tests and demos.
// - `MD_DISABLED_PROVIDERS` (none by default): providers left out, comma separated by source id
//   (`binance`, `coinbase`, `okx`, `kraken`, `bybit`, `gate`, `mexc`, `dex_screener`, `coin_gecko`),
//   or `all`. Their markets are neither searched nor served. Ignored in fixture mode.
// - `MD_WEBHOOK_PRIVATE_ADDRESSES` (none by default): addresses and networks (`192.168.1.20`,
//   `172.17.0.0/16`), comma separated, that webhooks may reach although they are not on the public
//   internet (S3): a trading bridge on this computer or its network.
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';
import { MARKET_SOURCES, type MarketSource } from './compose/providers.ts';
import { type ProxyTrust, parseProxyTrust } from './http/security.ts';
import { isNetwork } from './outbound/index.ts';

/** The data folder, in the home folder, when `MD_DATA_DIR` is not set. */
export const DEFAULT_DATA_FOLDER = 'md-data';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8080;
export const DEFAULT_WEB_ROOT = '../web/dist';
export const DEFAULT_LOG_LEVEL = 'info';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type ServerLogLevel = (typeof LOG_LEVELS)[number];

/** Where market data comes from. */
export interface MarketConfig {
  /** `MD_MARKET_FIXTURE`: the fixture provider instead of the exchanges. */
  readonly fixture: boolean;
  /** `MD_DISABLED_PROVIDERS`: exchanges left out. */
  readonly disabledProviders: readonly MarketSource[];
}

/** Every exchange, no fixture: what a config without `market` means. */
export const DEFAULT_MARKET_CONFIG: MarketConfig = Object.freeze({
  fixture: false,
  disabledProviders: Object.freeze([]),
});

export interface ServerConfig {
  readonly dataDir: string;
  readonly host: string;
  readonly port: number;
  /** The proxy hops believed (S4): `false` none, `true` one, or a count. */
  readonly trustProxy: ProxyTrust;
  readonly webRoot: string;
  readonly logLevel: ServerLogLevel;
  /** Absent: `DEFAULT_MARKET_CONFIG`. `loadConfig` always sets it. */
  readonly market?: MarketConfig;
  /** Private addresses and networks webhooks may reach (S3). Absent: none. */
  readonly webhookPrivateAddresses?: readonly string[];
}

export interface ConfigIssue {
  readonly field: string;
  readonly message: string;
}

export interface ConfigError {
  readonly kind: 'invalid_config';
  readonly issues: readonly ConfigIssue[];
  readonly message: string;
}

export type ConfigResult =
  | { readonly ok: true; readonly config: ServerConfig }
  | { readonly ok: false; readonly error: ConfigError };

const PortEnv = z.string().transform((raw, ctx): number => {
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    ctx.addIssue({ code: 'custom', message: 'Must be an integer port between 0 and 65535.' });
    return z.NEVER;
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    ctx.addIssue({ code: 'custom', message: 'Must be an integer port between 0 and 65535.' });
    return z.NEVER;
  }
  return value;
});

const BooleanEnv = z.string().transform((raw, ctx): boolean => {
  const normalized = raw.trim().toLowerCase();
  if (normalized === '' || normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
    return true;
  }
  ctx.addIssue({
    code: 'custom',
    message: 'Must be a boolean value (true, false, 1, 0, yes, or no).',
  });
  return z.NEVER;
});

/** A boolean, or a count of proxy hops: `0` is `false` and `1` is `true`, as before. */
const ProxyTrustEnv = z.string().transform((raw, ctx): ProxyTrust => {
  const parsed = parseProxyTrust(raw);
  if (parsed.ok) return parsed.trust;
  ctx.addIssue({ code: 'custom', message: parsed.message });
  return z.NEVER;
});

const DISABLE_ALL = 'all';

const ProvidersEnv = z.string().transform((raw, ctx): MarketSource[] => {
  const names = raw
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name !== '');
  if (names.includes(DISABLE_ALL)) return [...MARKET_SOURCES];
  const known = new Set<string>(MARKET_SOURCES);
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: `Unknown provider ${unknown.map((name) => `"${name}"`).join(', ')}. Use ${DISABLE_ALL} or a comma-separated list of: ${MARKET_SOURCES.join(', ')}.`,
    });
    return z.NEVER;
  }
  return MARKET_SOURCES.filter((source) => names.includes(source));
});

const NetworksEnv = z.string().transform((raw, ctx): string[] => {
  const networks = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  const wrong = networks.filter((entry) => !isNetwork(entry));
  if (wrong.length > 0) {
    ctx.addIssue({
      code: 'custom',
      message: `Not an address or a network: ${wrong.map((entry) => `"${entry}"`).join(', ')}. Use a comma-separated list such as 127.0.0.1,192.168.1.0/24.`,
    });
    return z.NEVER;
  }
  return networks;
});

const NonEmptyEnv = z
  .string()
  .transform((raw) => raw.trim())
  .pipe(z.string().min(1, 'Must not be empty.'));

const EnvSchema = z.object({
  MD_DATA_DIR: NonEmptyEnv.optional(),
  MD_HOST: NonEmptyEnv.optional(),
  MD_PORT: PortEnv.optional(),
  MD_TRUST_PROXY: ProxyTrustEnv.optional(),
  MD_WEB_ROOT: NonEmptyEnv.optional(),
  MD_LOG_LEVEL: z
    .string()
    .transform((raw) => raw.trim().toLowerCase())
    .pipe(z.enum(LOG_LEVELS))
    .optional(),
  MD_MARKET_FIXTURE: BooleanEnv.optional(),
  MD_DISABLED_PROVIDERS: ProvidersEnv.optional(),
  MD_WEBHOOK_PRIVATE_ADDRESSES: NetworksEnv.optional(),
});

/**
 * Loads and validates server configuration from `env` (defaulting to `process.env`).
 * Relative paths (`MD_DATA_DIR`, `MD_WEB_ROOT`) are resolved against `cwd`; without `MD_DATA_DIR`,
 * the data folder is `DEFAULT_DATA_FOLDER` in `home`.
 */
export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): ConfigResult {
  const parsed = EnvSchema.safeParse({
    MD_DATA_DIR: env.MD_DATA_DIR,
    MD_HOST: env.MD_HOST,
    MD_PORT: env.MD_PORT,
    MD_TRUST_PROXY: env.MD_TRUST_PROXY,
    MD_WEB_ROOT: env.MD_WEB_ROOT,
    MD_LOG_LEVEL: env.MD_LOG_LEVEL,
    MD_MARKET_FIXTURE: env.MD_MARKET_FIXTURE,
    MD_DISABLED_PROVIDERS: env.MD_DISABLED_PROVIDERS,
    MD_WEBHOOK_PRIVATE_ADDRESSES: env.MD_WEBHOOK_PRIVATE_ADDRESSES,
  });

  if (!parsed.success) {
    const issues: ConfigIssue[] = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'env',
      message: issue.message,
    }));
    const summary = issues.map((issue) => `${issue.field}: ${issue.message}`).join('; ');
    return {
      ok: false,
      error: {
        kind: 'invalid_config',
        issues,
        message: `Invalid server configuration: ${summary}`,
      },
    };
  }

  const data = parsed.data;
  return {
    ok: true,
    config: {
      dataDir:
        data.MD_DATA_DIR === undefined
          ? resolve(cwd, home, DEFAULT_DATA_FOLDER)
          : resolve(cwd, data.MD_DATA_DIR),
      host: data.MD_HOST ?? DEFAULT_HOST,
      port: data.MD_PORT ?? DEFAULT_PORT,
      trustProxy: data.MD_TRUST_PROXY ?? false,
      webRoot: resolve(cwd, data.MD_WEB_ROOT ?? DEFAULT_WEB_ROOT),
      logLevel: data.MD_LOG_LEVEL ?? DEFAULT_LOG_LEVEL,
      market: {
        fixture: data.MD_MARKET_FIXTURE ?? DEFAULT_MARKET_CONFIG.fixture,
        disabledProviders: data.MD_DISABLED_PROVIDERS ?? DEFAULT_MARKET_CONFIG.disabledProviders,
      },
      webhookPrivateAddresses: data.MD_WEBHOOK_PRIVATE_ADDRESSES ?? [],
    },
  };
}
