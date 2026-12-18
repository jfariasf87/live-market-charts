// Connector on/off controller and live status aggregator for Settings ▸ Connectors and
// `GET /api/market/providers` / `PUT /api/market/providers/:source`.
import { type EpochMs, SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type { ProviderStatus } from '@md/protocol/market';
import type { MarketProvider, ProviderError } from '@md/providers/provider';
import type { Clock } from '../../contracts/clock.ts';
import type { SettingsRepository } from '../../contracts/repositories/settings.ts';
import type { QuoteProviderHealth } from '../quotes/engine.ts';

/** Sources that require an API key before they can serve data. */
const KEY_REQUIRED_SOURCES: ReadonlySet<SourceId> = new Set(['alpaca', 'coin_market_cap']);

export interface ConnectorControllerOptions {
  readonly providers: readonly MarketProvider[];
  readonly settings?: Pick<SettingsRepository, 'read' | 'save'>;
  readonly clock: Clock;
  /** Sources disabled at boot via environment (`MD_DISABLED_PROVIDERS`). */
  readonly initialDisabled?: readonly SourceId[];
  /** Live quote health snapshot provider (from `QuotesService`). */
  readonly quoteHealth?: () => readonly QuoteProviderHealth[];
  /** Whether a keyed source currently has saved credentials. */
  readonly hasKey?: (source: 'alpaca' | 'coin_market_cap' | 'kalshi') => boolean;
}

export interface ConnectorController {
  /** Whether `source` is currently enabled (not turned off in Settings). */
  isEnabled(source: SourceId): boolean;
  /** Returns all currently disabled sources. */
  disabledSources(): readonly SourceId[];
  /** Turns `source` on or off, persisting to settings and notifying listeners immediately. */
  setEnabled(source: SourceId, enabled: boolean): ProviderStatus[];
  /** Records the latest outcome from a candle/search/quote call so status reflects live health. */
  recordOutcome(source: SourceId, error?: ProviderError): void;
  /** Registers a listener invoked immediately when any connector is toggled on or off. */
  onChange(listener: (source: SourceId, enabled: boolean) => void): () => void;
  /** Returns live `ProviderStatus` for every connector. */
  statuses(): ProviderStatus[];
  /** Returns live `ProviderStatus` for one connector. */
  statusOf(source: SourceId): ProviderStatus;
}

interface RecentOutcome {
  readonly lastSuccessAt?: EpochMs;
  readonly errorKind?: ProviderError['kind'];
  readonly errorMessage?: string;
  readonly since?: EpochMs;
  readonly retryAt?: EpochMs;
}

export function createConnectorController(
  options: ConnectorControllerOptions,
): ConnectorController {
  const registered = new Set<SourceId>(options.providers.map((p) => p.source));
  const disabled = new Set<SourceId>();

  if (options.initialDisabled !== undefined) {
    for (const source of options.initialDisabled) disabled.add(source);
  }
  const saved = options.settings?.read().settings.disabledProviders;
  if (saved !== undefined) {
    for (const source of saved) disabled.add(source);
  }

  const outcomes = new Map<SourceId, RecentOutcome>();
  const listeners = new Set<(source: SourceId, enabled: boolean) => void>();

  const persistDisabled = (): void => {
    if (options.settings === undefined) return;
    const current = options.settings.read();
    const list = SOURCE_IDS.filter((source) => disabled.has(source));
    options.settings.save({ ...current.settings, disabledProviders: list }, current.revision);
  };

  const statusOf = (
    source: SourceId,
    healthBySource?: ReadonlyMap<SourceId, QuoteProviderHealth>,
  ): ProviderStatus => {
    const now = options.clock.now();
    const quoteHealth = healthBySource?.get(source);
    const recent = outcomes.get(source);
    const lastSuccessAt =
      quoteHealth?.lastSuccessfulQuoteMs !== null &&
      quoteHealth?.lastSuccessfulQuoteMs !== undefined
        ? recent?.lastSuccessAt !== undefined
          ? Math.max(quoteHealth.lastSuccessfulQuoteMs, recent.lastSuccessAt)
          : quoteHealth.lastSuccessfulQuoteMs
        : recent?.lastSuccessAt;
    const times = lastSuccessAt !== undefined ? { lastSuccessAt } : {};

    if (disabled.has(source)) {
      return { source, state: 'disabled', ...times };
    }
    if (
      KEY_REQUIRED_SOURCES.has(source) &&
      !registered.has(source) &&
      options.hasKey?.(source as 'alpaca' | 'coin_market_cap') !== true
    ) {
      return { source, state: 'missing_key', ...times };
    }

    if (recent?.errorKind === 'region_blocked') {
      return { source, state: 'region_blocked', ...times };
    }
    if (recent?.errorKind === 'missing_key') {
      return { source, state: 'missing_key', ...times };
    }
    if (
      recent?.errorKind === 'rate_limited' &&
      recent.retryAt !== undefined &&
      recent.retryAt > now
    ) {
      return { source, state: 'rate_limited', retryAt: recent.retryAt, ...times };
    }
    if (quoteHealth !== undefined && quoteHealth.lastError !== null) {
      if (quoteHealth.lastErrorKind === 'rate_limited') {
        return {
          source,
          state: 'rate_limited',
          retryAt: quoteHealth.retryAtMs ?? now + 15_000,
          ...times,
        };
      }
      if (quoteHealth.lastErrorKind === 'region_blocked') {
        return { source, state: 'region_blocked', ...times };
      }
      if (quoteHealth.lastErrorKind === 'missing_key') {
        return { source, state: 'missing_key', ...times };
      }
      return {
        source,
        state: 'failing',
        lastError: quoteHealth.lastErrorKind ?? 'other',
        message: quoteHealth.lastError,
        since: recent?.since ?? now,
        ...times,
      };
    }
    if (recent?.errorKind !== undefined && recent.errorKind !== 'unknown_market') {
      return {
        source,
        state: 'failing',
        lastError: recent.errorKind,
        message: recent.errorMessage ?? 'Provider request failed.',
        since: recent.since ?? now,
        ...times,
      };
    }

    return { source, state: 'available', ...times };
  };

  const statuses = (): ProviderStatus[] => {
    const healthList = options.quoteHealth?.() ?? [];
    const healthMap = new Map<SourceId, QuoteProviderHealth>(
      healthList.map((entry) => [entry.source, entry]),
    );
    return SOURCE_IDS.map((source) => statusOf(source, healthMap));
  };

  return {
    isEnabled(source) {
      return !disabled.has(source);
    },

    disabledSources() {
      return SOURCE_IDS.filter((source) => disabled.has(source));
    },

    setEnabled(source, enabled) {
      const wasEnabled = !disabled.has(source);
      if (enabled) {
        disabled.delete(source);
      } else {
        disabled.add(source);
      }
      if (wasEnabled !== enabled) {
        persistDisabled();
        for (const listener of [...listeners]) {
          listener(source, enabled);
        }
      }
      return statuses();
    },

    recordOutcome(source, error) {
      const now = options.clock.now();
      const prev = outcomes.get(source);
      if (error === undefined) {
        outcomes.set(source, { lastSuccessAt: now });
        return;
      }
      if (error.kind === 'disabled' || error.kind === 'unsupported_timeframe') return;
      outcomes.set(source, {
        ...(prev?.lastSuccessAt !== undefined ? { lastSuccessAt: prev.lastSuccessAt } : {}),
        errorKind: error.kind,
        errorMessage: error.message,
        since: prev?.since ?? now,
        ...(error.kind === 'rate_limited' ? { retryAt: now + (error.retryAfterMs ?? 15_000) } : {}),
      });
    },

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    statuses,

    statusOf(source) {
      const healthList = options.quoteHealth?.() ?? [];
      const healthMap = new Map<SourceId, QuoteProviderHealth>(
        healthList.map((entry) => [entry.source, entry]),
      );
      return statusOf(source, healthMap);
    },
  };
}
