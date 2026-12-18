// A compared market at its own price (`OverlayScale` `price`), which DegenView does not have: the
// scale a new market starts on, and what the list operations and the mappings make of it.
import type { MarketRef } from '@md/protocol/base';
import { CompareOverlay } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import {
  addOverlay,
  applyOverlayCommand,
  defaultOverlayScale,
  OVERLAY_MAIN_SCALE,
  OVERLAY_PRICE_SCALE,
  overlayGroup,
  overlayMappings,
  rebasedValue,
  sameOverlayScale,
  setOverlayScale,
} from './index.ts';

const BTC_BINANCE: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };

function scaleFor(source: MarketRef['source'], symbol: string, main = BTC_BINANCE) {
  return defaultOverlayScale(main, { source, symbol }).kind;
}

describe('the scale a compared market starts on', () => {
  it('the same asset on another exchange is drawn at its own price', () => {
    expect(scaleFor('kraken', 'BTC/USDT')).toBe('price');
    expect(scaleFor('bybit', 'BTCUSDT')).toBe('price');
    expect(scaleFor('okx', 'BTC-USDT')).toBe('price');
    expect(scaleFor('gate', 'BTC_USDT')).toBe('price');
    expect(scaleFor('binance_futures', 'BTCUSDT')).toBe('price');
  });

  it('the dollar and its stablecoins are one money', () => {
    expect(scaleFor('coinbase', 'BTC-USD')).toBe('price');
    expect(scaleFor('kraken', 'BTC/USD')).toBe('price');
    expect(scaleFor('binance', 'BTCFDUSD')).toBe('price');
    expect(scaleFor('hyperliquid', 'BTC')).toBe('price');
    expect(scaleFor('mexc', 'BTCUSD1')).toBe('price');
  });

  it('Kraken spells Bitcoin XBT and still names the same asset', () => {
    expect(scaleFor('kraken', 'XBT/USD')).toBe('price');
    expect(scaleFor('binance', 'BTCUSDT', { source: 'kraken', symbol: 'XBT/USDT' })).toBe('price');
  });

  it('a bare asset takes the quote its exchange gives it', () => {
    // `BTC` on Coinbase is BTC-USD, on OKX BTC-USDT: both dollars.
    expect(scaleFor('coinbase', 'BTC')).toBe('price');
    expect(scaleFor('okx', 'btc')).toBe('price');
  });

  it('another asset, or the same asset in another money, is rebased', () => {
    expect(scaleFor('binance', 'ETHUSDT')).toBe('main');
    expect(scaleFor('kraken', 'ETH/USD')).toBe('main');
    expect(scaleFor('binance', 'BTCEUR')).toBe('main');
    expect(scaleFor('coinbase', 'BTC-EUR')).toBe('main');
    expect(scaleFor('binance', 'ETHBTC')).toBe('main');
  });

  it('a market whose symbol names no pair is rebased', () => {
    expect(scaleFor('alpaca', 'BTC')).toBe('main');
    expect(scaleFor('coin_gecko', 'bitcoin')).toBe('main');
    expect(scaleFor('kraken', 'BTC/USDT', { source: 'alpaca', symbol: 'MSTR' })).toBe('main');
  });

  it('adding takes the scale it is given, and the chart scale without one', () => {
    const given = addOverlay(
      [],
      BTC_BINANCE,
      { source: 'kraken', symbol: 'BTC/USDT' },
      {
        scale: OVERLAY_PRICE_SCALE,
      },
    ).overlays;
    expect(given[0]?.scale).toEqual({ kind: 'price' });
    const plain = addOverlay([], BTC_BINANCE, { source: 'kraken', symbol: 'BTC/USDT' }).overlays;
    expect(plain[0]?.scale).toEqual({ kind: 'main' });
  });
});

describe('a market at its own price in the list', () => {
  const list = addOverlay([], BTC_BINANCE, { source: 'kraken', symbol: 'BTC/USDT' }).overlays;
  const id = list[0]?.id ?? '';

  it('setting the price scale puts it there, once', () => {
    const set = setOverlayScale(list, id, { kind: 'price' });
    expect(set.changed).toBe(true);
    expect(set.overlays[0]?.scale).toEqual({ kind: 'price' });
    expect(overlayGroup(set.overlays[0] as CompareOverlay)).toBeNull();
    expect(setOverlayScale(set.overlays, id, { kind: 'price' }).changed).toBe(false);
    const back = applyOverlayCommand(set.overlays, {
      kind: 'set_scale',
      id,
      choice: { kind: 'main' },
    });
    expect(back.overlays[0]?.scale).toEqual({ kind: 'main' });
  });

  it('sharing with a market at its own price puts this one there too', () => {
    const two = addOverlay(setOverlayScale(list, id, { kind: 'price' }).overlays, BTC_BINANCE, {
      source: 'coinbase',
      symbol: 'BTC-USD',
    }).overlays;
    const second = two[1]?.id ?? '';
    const shared = setOverlayScale(two, second, { kind: 'shared_with', target: id });
    expect(shared.overlays[1]?.scale).toEqual({ kind: 'price' });
  });

  it('the price scale equals only itself', () => {
    expect(sameOverlayScale(OVERLAY_PRICE_SCALE, { kind: 'price' })).toBe(true);
    expect(sameOverlayScale(OVERLAY_PRICE_SCALE, OVERLAY_MAIN_SCALE)).toBe(false);
    expect(sameOverlayScale(OVERLAY_MAIN_SCALE, OVERLAY_PRICE_SCALE)).toBe(false);
    expect(sameOverlayScale(OVERLAY_PRICE_SCALE, { kind: 'own', group: '1' })).toBe(false);
    expect(sameOverlayScale({ kind: 'own', group: '1' }, { kind: 'own', group: '2' })).toBe(false);
    expect(sameOverlayScale({ kind: 'own', group: '1' }, { kind: 'own', group: '1' })).toBe(true);
  });

  it('the layout schema takes a stored price scale', () => {
    const stored = { ...list[0], scale: { kind: 'price' } };
    expect(CompareOverlay.safeParse(stored).success).toBe(true);
  });
});

describe('what a market at its own price maps to', () => {
  it('its value is the price it is drawn at, with no baseline', () => {
    const [mapping] = overlayMappings(
      [{ scale: OVERLAY_PRICE_SCALE, values: [null, 101, 99] }],
      50,
    );
    expect(mapping).toEqual({ kind: 'price' });
    expect(rebasedValue({ kind: 'price' }, 101.5)).toBe(101.5);
  });

  it('it needs no reference price and no value in view to be mapped', () => {
    expect(overlayMappings([{ scale: OVERLAY_PRICE_SCALE, values: [] }], null)).toEqual([
      { kind: 'price' },
    ]);
  });

  it('a rebased line beside it keeps its own mapping', () => {
    const mappings = overlayMappings(
      [
        { scale: OVERLAY_PRICE_SCALE, values: [100, 110] },
        { scale: OVERLAY_MAIN_SCALE, values: [20, 22] },
      ],
      50,
    );
    expect(mappings).toEqual([{ kind: 'price' }, { kind: 'main', baseline: 20, reference: 50 }]);
    expect(rebasedValue(mappings[1] ?? { kind: 'unmapped' }, 22)).toBeCloseTo(55, 10);
  });
});
