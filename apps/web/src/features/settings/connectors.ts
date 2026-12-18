// Pure metadata and status phrasing for Settings ▸ Connectors.
import { SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import type { ProviderStatus } from '@md/protocol/market';
import { en, type Messages } from '../../i18n/index.ts';

export interface ConnectorMeta {
  readonly source: SourceId;
  readonly name: string;
}

/** Every market data connector in Settings ▸ Connectors, in display order. */
export const CONNECTOR_LIST: readonly ConnectorMeta[] = [
  { source: 'binance', name: SOURCE_DISPLAY_NAMES.binance },
  { source: 'binance_futures', name: SOURCE_DISPLAY_NAMES.binance_futures },
  { source: 'coinbase', name: SOURCE_DISPLAY_NAMES.coinbase },
  { source: 'okx', name: SOURCE_DISPLAY_NAMES.okx },
  { source: 'kraken', name: SOURCE_DISPLAY_NAMES.kraken },
  { source: 'bybit', name: SOURCE_DISPLAY_NAMES.bybit },
  { source: 'bybit_perp', name: SOURCE_DISPLAY_NAMES.bybit_perp },
  { source: 'hyperliquid', name: SOURCE_DISPLAY_NAMES.hyperliquid },
  { source: 'gate', name: SOURCE_DISPLAY_NAMES.gate },
  { source: 'mexc', name: SOURCE_DISPLAY_NAMES.mexc },
  { source: 'dex_screener', name: SOURCE_DISPLAY_NAMES.dex_screener },
  { source: 'coin_gecko', name: SOURCE_DISPLAY_NAMES.coin_gecko },
  { source: 'frankfurter', name: SOURCE_DISPLAY_NAMES.frankfurter },
  { source: 'polymarket', name: SOURCE_DISPLAY_NAMES.polymarket },
  { source: 'kalshi', name: SOURCE_DISPLAY_NAMES.kalshi },
  { source: 'alpaca', name: SOURCE_DISPLAY_NAMES.alpaca },
  { source: 'coin_market_cap', name: SOURCE_DISPLAY_NAMES.coin_market_cap },
];

/** Localised coverage and optional API-key note for `source`. */
export function connectorDescription(source: SourceId, messages: Messages = en): string {
  const { coverage, keyNotes } = messages.settings.connectors;
  const line = coverage[source];
  const note =
    source === 'kalshi'
      ? keyNotes.kalshi
      : source === 'alpaca'
        ? keyNotes.alpaca
        : source === 'coin_market_cap'
          ? keyNotes.coin_market_cap
          : undefined;
  return note === undefined ? line : `${line} · ${note}`;
}

export type StatusTone = 'ok' | 'muted' | 'caution' | 'down';

export function statusPresentation(
  status: ProviderStatus | undefined,
  messages: Messages = en,
): {
  readonly label: string;
  readonly tone: StatusTone;
} {
  const labels = messages.settings.connectors.status;
  if (status === undefined) return { label: labels.available, tone: 'ok' };
  switch (status.state) {
    case 'available':
      return { label: labels.available, tone: 'ok' };
    case 'disabled':
      return { label: labels.disabled, tone: 'muted' };
    case 'rate_limited':
      return { label: labels.rateLimited, tone: 'caution' };
    case 'region_blocked':
      return { label: labels.regionBlocked, tone: 'down' };
    case 'missing_key':
      return { label: labels.missingKey, tone: 'muted' };
    case 'failing':
      return { label: labels.failing, tone: 'down' };
  }
}
