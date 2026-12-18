// Ported from DegenView src/model/drawings/market.rs (GPL-3.0-only).
import type { MarketRef } from '@md/protocol/base';
import {
  type Drawing,
  isReadableDrawing,
  MarketDrawings,
  StoredDrawing,
  type UnreadableDrawing,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { marketKey } from '../../market/instrument/index.ts';
import { defaultStyle } from '../style/index.ts';
import {
  allMarketDrawings,
  buildDrawing,
  countMarketDrawings,
  drawingsForMarket,
  flattenMarketDrawings,
  groupDrawingsByMarket,
  putMarketDrawings,
  takeMarketDrawings,
} from './index.ts';

const BTC: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const ADA: MarketRef = { source: 'coinbase', symbol: 'ADA-EUR' };
const OKX_BTC: MarketRef = { source: 'okx', symbol: 'BTC-USDT' };

function line(id: string): Drawing {
  const drawing = buildDrawing(
    'trend_line',
    id,
    [
      { time: 1_000, price: 10 },
      { time: 2_000, price: 20 },
    ],
    defaultStyle('trend_line'),
  );
  if (!drawing) throw new Error('expected a trend line');
  return drawing;
}

const roundTripSet = (set: MarketDrawings): MarketDrawings =>
  MarketDrawings.parse(JSON.parse(JSON.stringify(set))) as MarketDrawings;

describe('drawing/model market sets (DegenView model/drawings/market.rs)', () => {
  it('saved_drawings_are_one_flat_list_that_names_each_market_and_its_format', () => {
    let sets = putMarketDrawings([], BTC, [line('1'), line('2')]);
    sets = putMarketDrawings(sets, ADA, [line('3')]);
    // Every per-market set validates strictly against the protocol's MarketDrawings schema.
    expect(sets.map(roundTripSet)).toEqual(sets);
    const values = flattenMarketDrawings(sets);
    expect(values).toHaveLength(3);
    const markets = values.map((entry) => marketKey(entry.market));
    expect(markets).toEqual(['BINANCE:BTCUSDT', 'BINANCE:BTCUSDT', 'COINBASE:ADA-EUR']);
    for (const entry of values) {
      expect(StoredDrawing.safeParse(entry.drawing).success).toBe(true);
    }
  });

  it('they_come_back_filed_under_their_markets_in_their_order', () => {
    let sets = putMarketDrawings([], BTC, [line('2'), line('1')]);
    sets = putMarketDrawings(sets, ADA, [line('3')]);
    const back = groupDrawingsByMarket(
      JSON.parse(JSON.stringify(flattenMarketDrawings(sets))) as ReturnType<
        typeof flattenMarketDrawings
      >,
    );
    expect(back).toEqual(sets);
    expect(back.map(roundTripSet)).toEqual(sets);
    expect(drawingsForMarket(back, BTC).map((row) => row.id)).toEqual(['2', '1']);
    expect(drawingsForMarket(back, OKX_BTC)).toEqual([]);
    expect(allMarketDrawings(back).map((row) => row.id)).toEqual(['2', '1', '3']);
  });

  it('a_drawing_that_names_no_market_is_dropped', () => {
    const bare = { drawing: line('1') };
    const named = flattenMarketDrawings(putMarketDrawings([], BTC, [line('2')]))[0];
    if (!named) throw new Error('expected a named drawing');
    const empty = { market: { source: 'binance', symbol: '' } as MarketRef, drawing: line('3') };
    const blank = { market: { source: 'binance', symbol: '   ' } as MarketRef, drawing: line('4') };
    const nulled = { market: null, drawing: line('5') };

    const back = groupDrawingsByMarket([bare, named, empty, blank, nulled]);
    expect(countMarketDrawings(back)).toBe(1);
    expect(back).toHaveLength(1);
    expect(drawingsForMarket(back, BTC)[0]?.id).toBe('2');
  });

  it('a_drawing_this_build_cannot_read_keeps_its_market_and_its_bytes', () => {
    const future = {
      id: '41',
      tool: 'hologram',
      since: 9,
      anchors: [],
    } as UnreadableDrawing;

    const back = groupDrawingsByMarket([{ market: BTC, drawing: future }]);
    const first = drawingsForMarket(back, BTC)[0];
    expect(first).toBeDefined();
    expect(first && isReadableDrawing(first)).toBe(false);
    expect(back[0] && roundTripSet(back[0]).drawings).toEqual([future]);
    expect(flattenMarketDrawings(back)).toEqual([{ market: BTC, drawing: future }]);
  });

  it('an_unreadable_drawing_that_names_no_market_takes_the_one_it_is_filed_under', () => {
    const unreadable = {
      id: '5',
      tool: 'hologram',
      x: 1,
    } as UnreadableDrawing;

    const sets = putMarketDrawings([], BTC, [unreadable]);
    const back = groupDrawingsByMarket(
      JSON.parse(JSON.stringify(flattenMarketDrawings(sets))) as ReturnType<
        typeof flattenMarketDrawings
      >,
    );
    expect(drawingsForMarket(back, BTC)).toHaveLength(1);
    expect(drawingsForMarket(back, BTC)[0]).toEqual(unreadable);
    expect(back[0] && roundTripSet(back[0]).drawings).toEqual([unreadable]);
  });

  it('a_geometry_it_cannot_read_stays_with_the_market_it_was_drawn_on', () => {
    const unknown = {
      id: '7',
      tool: 'hologram',
      payload: {},
    } as UnreadableDrawing;

    const back = groupDrawingsByMarket([{ market: OKX_BTC, drawing: unknown }]);
    expect(drawingsForMarket(back, OKX_BTC)).toHaveLength(1);
    expect(drawingsForMarket(back, OKX_BTC)[0]).toEqual(unknown);
    expect(back[0] && roundTripSet(back[0]).drawings).toEqual([unknown]);
    expect(flattenMarketDrawings(back)).toEqual([{ market: OKX_BTC, drawing: unknown }]);
  });

  it('an_empty_set_leaves_no_entry', () => {
    const sets = putMarketDrawings([], BTC, [line('1')]);
    const { taken, sets: afterTake } = takeMarketDrawings(sets, BTC);
    expect(taken).toHaveLength(1);
    expect(countMarketDrawings(afterTake)).toBe(0);
    expect(afterTake).toEqual([]);

    const cleared = putMarketDrawings(sets, BTC, []);
    expect(countMarketDrawings(cleared)).toBe(0);
    expect(cleared).toEqual([]);
    expect(flattenMarketDrawings(cleared)).toEqual([]);
  });

  it('groups market aliases together and keeps unreadable rows in place among readable ones', () => {
    const unreadable = { id: 'u1', tool: 'wolfe_wave', extra: { k: 1 } } as UnreadableDrawing;
    const grouped = groupDrawingsByMarket([
      { market: { source: 'binance', symbol: 'btc' }, drawing: line('1') },
      { market: { source: 'binance', symbol: 'BTC/USDT' }, drawing: unreadable },
      { market: { source: 'binance', symbol: 'btcusdt' }, drawing: line('2') },
    ]);

    expect(grouped).toHaveLength(1);
    expect(grouped[0]?.market).toEqual(BTC);
    expect(grouped[0]?.drawings).toEqual([line('1'), unreadable, line('2')]);
    expect(drawingsForMarket(grouped, { source: 'binance', symbol: 'BTC/USDT' })).toEqual([
      line('1'),
      unreadable,
      line('2'),
    ]);
    expect(grouped[0] && roundTripSet(grouped[0])).toEqual(grouped[0]);
  });

  it('preserves revision on update and never mutates input collections', () => {
    const initial = putMarketDrawings([], BTC, [line('1')], 4);
    const snapshot = JSON.parse(JSON.stringify(initial)) as MarketDrawings[];

    const updated = putMarketDrawings(initial, BTC, [line('1'), line('2')]);
    expect(updated[0]?.revision).toBe(4);
    expect(updated[0]?.drawings.map((row) => row.id)).toEqual(['1', '2']);
    expect(initial).toEqual(snapshot);

    const taken = takeMarketDrawings(updated, { source: 'binance', symbol: 'btc' });
    expect(taken.taken.map((row) => row.id)).toEqual(['1', '2']);
    expect(taken.sets).toEqual([]);
    expect(updated[0]?.drawings.map((row) => row.id)).toEqual(['1', '2']);
  });
});
