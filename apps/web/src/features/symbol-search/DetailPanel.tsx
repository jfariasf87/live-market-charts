// Ported from DegenView src/ui/chart/symbol_picker/detail.rs (`market`, `price_line`,
// `status_line`, `venue_line`) and list.rs (`related_row`) (GPL-3.0-only).
import { marketKey, sameMarket } from '@md/core/market/instrument';
import { searchResultBaseAsset } from '@md/core/market/search';
import { type MarketRef, SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import type { Quote, SearchResult } from '@md/protocol/market';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeErrorCode, type Messages, useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { useLiveSocket } from '../../ws/LiveSocketProvider.tsx';
import {
  alsoTradesAs,
  amount,
  changeText,
  changeTone,
  compactDollars,
  relatedMarkets,
  signedChange,
  signedPercent,
} from './detail.ts';
import { marketName, subtitle } from './names.ts';
import { Monogram, PerpBadge } from './parts.tsx';
import { searchKey, searchOptions } from './search.ts';

const PANEL_WIDTH = 372;
export const DETAIL_MIN_VIEWPORT = 808;
const CHANGE_LINE_CHARS = 30;

const TONES = { up: 'text-up', down: 'text-down', flat: 'text-text-secondary' } as const;

type Priced = { readonly quote: Quote | null; readonly errorCode: string | null };

function useQuote(market: MarketRef): Priced {
  const socket = useLiveSocket();
  const key = marketKey(market);
  const [held, setHeld] = useState<(Priced & { readonly key: string }) | null>(null);
  const { source, symbol } = market;
  useEffect(() => {
    const wanted: MarketRef = { source, symbol };
    const wantedKey = marketKey(wanted);
    const subscription = socket.subscribeQuotes([wanted], {
      quotes: (quotes) => {
        const mine = quotes.find((quote) => sameMarket(quote.market, wanted));
        if (mine !== undefined) setHeld({ key: wantedKey, quote: mine, errorCode: null });
      },
      error: (code) => setHeld({ key: wantedKey, quote: null, errorCode: code }),
    });
    return () => subscription.close();
  }, [socket, source, symbol]);
  return held?.key === key ? held : { quote: null, errorCode: null };
}

function PriceLine({
  source,
  priced,
  fallbackPrice,
}: {
  readonly source: SourceId;
  readonly priced: Priced;
  readonly fallbackPrice?: number;
}) {
  const m = useMessages();
  const { quote, errorCode } = priced;
  const last = quote?.last ?? fallbackPrice;
  if (last === undefined) {
    const note = errorCode === null ? null : describeErrorCode(errorCode, m);
    const unsupported = quote?.freshness === 'unsupported' ? m.symbolSearch.detail.noQuotes : null;
    return (
      <p className="min-h-10 text-[15px] font-medium text-text-secondary">
        {note ?? quote?.note ?? unsupported ?? m.symbolSearch.detail.loadingPrice}
      </p>
    );
  }
  const percent = quote?.changePercent;
  const change = quote?.change;
  const lastText = amount(source, last);
  const moved =
    percent === undefined
      ? null
      : changeText(
          change === undefined ? null : signedChange(change, last, source),
          signedPercent(percent),
          (text) => lastText.length + text.length <= CHANGE_LINE_CHARS,
        );
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 tabular-nums">
      <span className="text-[34px] leading-10 font-semibold">{lastText}</span>
      {moved === null || percent === undefined ? null : (
        <span className={cx('text-[17px] font-medium', TONES[changeTone(percent)])}>{moved}</span>
      )}
    </p>
  );
}

function RelatedRow({ hit, onPick }: { readonly hit: SearchResult; readonly onPick: () => void }) {
  const m = useMessages();
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label={m.symbolSearch.detail.relatedRowAria(
        hit.symbol,
        SOURCE_DISPLAY_NAMES[hit.market.source],
      )}
      className="flex h-11 w-full items-center gap-3 rounded-lg px-3 text-start hover:bg-hover"
    >
      <Monogram text={searchResultBaseAsset(hit)} size={24} />
      <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{marketName(hit)}</span>
      <span className="shrink-0 text-text-secondary">{m.symbolSearch.tradingKinds[hit.kind]}</span>
      <span className="w-24 shrink-0 truncate text-end text-text-secondary">
        {SOURCE_DISPLAY_NAMES[hit.market.source]}
      </span>
    </button>
  );
}

function scheduleLabel(
  result: SearchResult,
  m: Messages,
): { readonly text: string; readonly live: boolean } {
  const d = m.symbolSearch.detail;
  if (result.kind === 'reference') {
    return { text: d.scheduleReference, live: false };
  }
  if (result.kind === 'perp' || result.trades24_7 === true) {
    return { text: d.schedule247, live: true };
  }
  if (result.kind === 'stock') {
    return { text: d.scheduleMarketHours, live: false };
  }
  return { text: d.scheduleOpen247, live: true };
}

export function DetailPanel({
  result,
  onPick,
}: {
  readonly result: SearchResult;
  readonly onPick: (result: SearchResult) => void;
}) {
  const m = useMessages();
  const d = m.symbolSearch.detail;
  const api = useApi();
  const priced = useQuote(result.market);
  const isPrediction = result.kind === 'prediction';
  const asset = searchResultBaseAsset(result);
  const related = useQuery({
    ...searchOptions(api, searchKey(asset), null, { scope: 'all' }),
    enabled: !isPrediction && asset !== '',
  });
  const others =
    isPrediction || related.data === undefined
      ? []
      : alsoTradesAs(relatedMarkets(related.data.results, asset), result);
  const { source } = result.market;
  const schedule = scheduleLabel(result, m);
  const metaParts = [SOURCE_DISPLAY_NAMES[source], m.symbolSearch.tradingKinds[result.kind]];
  if (result.country !== undefined) metaParts.push(result.country.toUpperCase());
  if (result.exchange !== undefined) metaParts.push(result.exchange);
  const stats = result.event?.stats;

  return (
    <aside
      aria-label={d.ariaLabel}
      className="flex shrink-0 flex-col overflow-y-auto border-s border-separator px-6 py-6"
      style={{ width: PANEL_WIDTH }}
    >
      <div className="flex items-center gap-4">
        <Monogram text={isPrediction ? result.symbol : asset} size={56} />
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate text-[24px] leading-8 font-bold">{marketName(result)}</p>
            {result.kind === 'perp' ? <PerpBadge /> : null}
          </div>
          <p className="truncate text-[14px] text-text-secondary">{subtitle(result)}</p>
        </div>
      </div>
      <div className="mt-6">
        <PriceLine
          source={source}
          priced={priced}
          {...(result.price !== undefined ? { fallbackPrice: result.price } : {})}
        />
      </div>
      <p className="mt-3 flex items-center gap-2 text-[14px] text-text-secondary">
        <span
          aria-hidden
          className={cx('size-2.5 rounded-full', schedule.live ? 'bg-up' : 'bg-text-tertiary')}
        />
        {schedule.text}
      </p>
      <p className="mt-1.5 text-[14px] text-text-secondary">{metaParts.join(' · ')}</p>

      {stats !== undefined ? (
        <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-separator pt-4 text-[13px]">
          {stats.volume !== undefined ? (
            <div>
              <dt className="text-text-tertiary">{d.volume}</dt>
              <dd className="font-medium tabular-nums">{compactDollars(stats.volume)}</dd>
            </div>
          ) : null}
          {stats.volume24h !== undefined ? (
            <div>
              <dt className="text-text-tertiary">{d.volume24h}</dt>
              <dd className="font-medium tabular-nums">{compactDollars(stats.volume24h)}</dd>
            </div>
          ) : null}
          {stats.liquidity !== undefined ? (
            <div>
              <dt className="text-text-tertiary">{d.liquidity}</dt>
              <dd className="font-medium tabular-nums">{compactDollars(stats.liquidity)}</dd>
            </div>
          ) : null}
          {stats.openInterest !== undefined ? (
            <div>
              <dt className="text-text-tertiary">{d.openInterest}</dt>
              <dd className="font-medium tabular-nums">{compactDollars(stats.openInterest)}</dd>
            </div>
          ) : null}
          {stats.category !== undefined ? (
            <div className="col-span-2">
              <dt className="text-text-tertiary">{d.category}</dt>
              <dd className="font-medium">{stats.category}</dd>
            </div>
          ) : null}
          {stats.about !== undefined ? (
            <div className="col-span-2 pt-1">
              <dt className="text-text-tertiary">{d.about}</dt>
              <dd className="mt-0.5 line-clamp-4 text-text-secondary">{stats.about}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}

      {others.length === 0 ? null : (
        <section aria-label={d.alsoTradesAs} className="mt-6 border-t border-separator pt-5">
          <h3 className="pb-2 text-[11.5px] font-semibold tracking-wide text-text-tertiary uppercase">
            {d.alsoTradesAs}
          </h3>
          <div className="-mx-3 flex flex-col">
            {others.map((hit) => (
              <RelatedRow key={marketKey(hit.market)} hit={hit} onPick={() => onPick(hit)} />
            ))}
          </div>
        </section>
      )}
    </aside>
  );
}
