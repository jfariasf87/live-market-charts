// Ported from DegenView src/model/overlay/mod.rs (12 of its 14 tests, GPL-3.0-only). The other 2
// tested its reader of DegenView's own JSON files, which this app does not import.
import type { MarketRef, PackedColor } from '@md/protocol/base';
import { CompareOverlay, OVERLAY_WIDTH_LIMITS } from '@md/protocol/layout';
import { describe, expect, it } from 'vitest';
import { marketRef } from '../../market/instrument/index.ts';
import {
  addOverlay,
  applyOverlayCommand,
  DEFAULT_OVERLAY_WIDTH,
  emptyOverlayFeed,
  findOverlay,
  OVERLAY_MAIN_SCALE,
  OVERLAY_PALETTE,
  overlayGroup,
  overlayMarkets,
  overlayName,
  removeOverlay,
  reorderOverlay,
  setOverlayScale,
  setOverlayVisible,
  setOverlayWidth,
} from './index.ts';

function market(symbol: string): MarketRef {
  return marketRef('binance', symbol);
}

function listOf(symbols: readonly string[]): CompareOverlay[] {
  const main = market('BTCUSDT');
  let list: CompareOverlay[] = [];
  for (const symbol of symbols) {
    const res = addOverlay(list, main, market(symbol));
    expect(res.outcome.kind).toBe('added');
    list = res.overlays;
  }
  return list;
}

describe('overlay — model', () => {
  it('ids_are_stable_and_not_reused_while_a_higher_one_lives', () => {
    let list = listOf(['ETHUSDT', 'SOLUSDT', 'BNBUSDT']);
    expect(list.map((o) => o.id)).toEqual(['1', '2', '3']);
    list = removeOverlay(list, '2').overlays;
    const next = addOverlay(list, market('BTCUSDT'), market('XRPUSDT'));
    expect(next.outcome).toEqual({ kind: 'added', id: '4' });
    expect(findOverlay(next.overlays, '3')?.market.symbol).toBe('BNBUSDT');
  });

  it('the_main_market_and_a_present_overlay_are_not_added_again', () => {
    const main = market('BTCUSDT');
    let list: CompareOverlay[] = [];
    expect(addOverlay(list, main, market('btc')).outcome).toEqual({ kind: 'main_market' });
    const first = addOverlay(list, main, market('ETHUSDT'));
    expect(first.outcome.kind).toBe('added');
    const id = first.outcome.kind === 'added' ? first.outcome.id : '';
    list = first.overlays;
    expect(addOverlay(list, main, market('eth/usdt')).outcome).toEqual({
      kind: 'duplicate',
      id,
    });
    expect(list).toHaveLength(1);
    // The same ticker on another provider is another market.
    const other = marketRef('coinbase', 'ETH-USD');
    expect(addOverlay(list, main, other).outcome.kind).toBe('added');
  });

  it('there_is_no_upper_bound', () => {
    const main = market('BTCUSDT');
    let list: CompareOverlay[] = [];
    for (let n = 0; n < 1_000; n += 1) {
      const added = addOverlay(list, main, marketRef('alpaca', `S${n}`));
      expect(added.outcome.kind).toBe('added');
      list = added.overlays;
    }
    expect(list).toHaveLength(1_000);
  });

  it('colours_are_distinct_until_the_palette_is_used_up_then_cycle', () => {
    const symbols = Array.from({ length: OVERLAY_PALETTE.length + 2 }, (_, n) => `S${n}USDT`);
    const list = listOf(symbols);
    const colors = list.map((o) => o.color);
    for (let n = 0; n < OVERLAY_PALETTE.length; n += 1) {
      expect(colors[n]).toBe(OVERLAY_PALETTE[n]);
    }
    expect(colors[OVERLAY_PALETTE.length]).toBe(OVERLAY_PALETTE[0]);
    expect(colors[OVERLAY_PALETTE.length + 1]).toBe(OVERLAY_PALETTE[1]);
  });

  it('takes its colours from a palette it is given, in order, then cycles; not in DegenView', () => {
    const palette: readonly PackedColor[] = [0xe57a9aff, 0xf2c49bff];
    let list: CompareOverlay[] = [];
    for (const symbol of ['A1USDT', 'B1USDT', 'C1USDT']) {
      list = addOverlay(list, market('BTCUSDT'), market(symbol), { palette }).overlays;
    }
    expect(list.map((o) => o.color)).toEqual([0xe57a9aff, 0xf2c49bff, 0xe57a9aff]);
    // A colour already taken, whichever palette it came from, is skipped.
    const mixed = addOverlay(listOf(['A1USDT']), market('BTCUSDT'), market('B1USDT'), {
      palette: [OVERLAY_PALETTE[0] ?? 0, 0xe57a9aff],
    }).overlays;
    expect(mixed.map((o) => o.color)).toEqual([OVERLAY_PALETTE[0], 0xe57a9aff]);
    // An empty palette is the usual one.
    const usual = addOverlay(listOf(['A1USDT']), market('BTCUSDT'), market('B1USDT'), {
      palette: [],
    }).overlays;
    expect(usual.map((o) => o.color)).toEqual([OVERLAY_PALETTE[0], OVERLAY_PALETTE[1]]);
  });

  it('removing_frees_a_colour_for_the_next_overlay', () => {
    let list = listOf(['A1USDT', 'B1USDT', 'C1USDT']);
    const freed = findOverlay(list, '2')?.color;
    list = removeOverlay(list, '2').overlays;
    list = addOverlay(list, market('BTCUSDT'), market('D1USDT')).overlays;
    expect(list[list.length - 1]?.color).toBe(freed);
  });

  it('reordering_moves_one_overlay_and_reports_no_ops', () => {
    let list = listOf(['A1USDT', 'B1USDT', 'C1USDT']);
    const order = (items: readonly CompareOverlay[]) => items.map((o) => o.id);

    let res = reorderOverlay(list, '1', 'forward');
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(order(list)).toEqual(['2', '1', '3']);

    res = reorderOverlay(list, '3', 'to_back');
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(order(list)).toEqual(['3', '2', '1']);

    expect(reorderOverlay(list, '3', 'backward').changed).toBe(false);
    expect(reorderOverlay(list, '1', 'to_front').changed).toBe(false);

    res = reorderOverlay(list, '3', 'to_front');
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(order(list)).toEqual(['2', '1', '3']);

    expect(reorderOverlay(list, '99', 'forward').changed).toBe(false);
  });

  it('visibility_and_width_report_changes_and_clamp', () => {
    let list = listOf(['A1USDT']);
    const id = '1';

    let res = setOverlayVisible(list, id, false);
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(setOverlayVisible(list, id, false).changed).toBe(false);

    res = setOverlayWidth(list, id, 100);
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(findOverlay(list, id)?.width).toBe(OVERLAY_WIDTH_LIMITS.max);

    res = setOverlayWidth(list, id, Number.NaN);
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(findOverlay(list, id)?.width).toBe(DEFAULT_OVERLAY_WIDTH);
  });

  it('scales_group_by_the_id_they_carry', () => {
    let list = listOf(['A1USDT', 'B1USDT', 'C1USDT']);
    let res = setOverlayScale(list, '1', { kind: 'own' });
    expect(res.changed).toBe(true);
    list = res.overlays;

    res = setOverlayScale(list, '2', { kind: 'shared_with', target: '1' });
    expect(res.changed).toBe(true);
    list = res.overlays;

    const two = findOverlay(list, '2');
    const three = findOverlay(list, '3');
    expect(two).toBeDefined();
    expect(three).toBeDefined();
    expect(overlayGroup(two as CompareOverlay)).toBe('1');
    expect(overlayGroup(three as CompareOverlay)).toBeNull();

    // Removing the id the group is named after leaves the others grouped.
    list = removeOverlay(list, '1').overlays;
    expect(overlayGroup(findOverlay(list, '2') as CompareOverlay)).toBe('1');

    // Sharing with one on the main scale puts this one on the main scale.
    res = setOverlayScale(list, '2', { kind: 'shared_with', target: '3' });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(findOverlay(list, '2')?.scale).toEqual(OVERLAY_MAIN_SCALE);
    expect(setOverlayScale(list, '2', { kind: 'shared_with', target: '77' }).changed).toBe(false);
  });

  it('a_list_round_trips_and_an_empty_one_is_an_empty_array', () => {
    let list = listOf(['ETHUSDT', 'SOLUSDT']);
    list = setOverlayScale(list, '2', { kind: 'own' }).overlays;
    list = setOverlayVisible(list, '1', false).overlays;
    const json = JSON.stringify(list);
    const decoded = (JSON.parse(json) as unknown[]).map((row) => CompareOverlay.parse(row));
    expect(decoded).toEqual(list);
    expect(JSON.stringify([])).toBe('[]');
  });

  it('an_unknown_market_is_kept_not_dropped', () => {
    const main = market('BTCUSDT');
    const ghost = marketRef('alpaca', 'DELISTED');
    const list = addOverlay([], main, ghost).overlays;
    const again = (JSON.parse(JSON.stringify(list)) as unknown[]).map((row) =>
      CompareOverlay.parse(row),
    );
    expect(again[0]?.market).toEqual(ghost);
  });

  it('commands_edit_one_overlay_and_report_whether_anything_changed', () => {
    let list = listOf(['A1USDT', 'B1USDT']);
    const id = '1';
    const red: PackedColor = 0xff0000ff;

    let res = applyOverlayCommand(list, { kind: 'set_color', id, color: red });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(applyOverlayCommand(list, { kind: 'set_color', id, color: red }).changed).toBe(false);

    res = applyOverlayCommand(list, { kind: 'set_dash', id, dash: 'dotted' });
    expect(res.changed).toBe(true);
    list = res.overlays;

    res = applyOverlayCommand(list, { kind: 'set_source', id, source: 'high' });
    expect(res.changed).toBe(true);
    list = res.overlays;

    res = applyOverlayCommand(list, { kind: 'set_label', id, showLabel: false });
    expect(res.changed).toBe(true);
    list = res.overlays;

    res = applyOverlayCommand(list, { kind: 'set_visible', id, visible: false });
    expect(res.changed).toBe(true);
    list = res.overlays;

    const overlay = findOverlay(list, id);
    expect(overlay).toBeDefined();
    expect([
      overlay?.color,
      overlay?.dash,
      overlay?.source,
      overlay?.showLabel,
      overlay?.visible,
    ]).toEqual([red, 'dotted', 'high', false, false]);

    expect(applyOverlayCommand(list, { kind: 'set_color', id: '9', color: red }).changed).toBe(
      false,
    );

    res = applyOverlayCommand(list, { kind: 'remove', id });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(applyOverlayCommand(list, { kind: 'remove', id }).changed).toBe(false);

    res = applyOverlayCommand(list, { kind: 'remove_all' });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(applyOverlayCommand(list, { kind: 'remove_all' }).changed).toBe(false);
    expect(list).toHaveLength(0);
  });

  it('showing_or_hiding_all_is_one_edit_that_reports_whether_anything_moved', () => {
    let list = listOf(['A1USDT', 'B1USDT', 'C1USDT']);
    expect(applyOverlayCommand(list, { kind: 'set_all_visible', visible: true }).changed).toBe(
      false,
    );
    list = setOverlayVisible(list, '2', false).overlays;

    let res = applyOverlayCommand(list, { kind: 'set_all_visible', visible: true });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(list.every((o) => o.visible)).toBe(true);

    res = applyOverlayCommand(list, { kind: 'set_all_visible', visible: false });
    expect(res.changed).toBe(true);
    list = res.overlays;
    expect(list.every((o) => !o.visible)).toBe(true);

    expect(applyOverlayCommand(list, { kind: 'set_all_visible', visible: false }).changed).toBe(
      false,
    );
    expect(applyOverlayCommand([], { kind: 'set_all_visible', visible: false }).changed).toBe(
      false,
    );
  });

  it('supports injected ids, legend names, market extraction and empty feeds', () => {
    const main = market('BTCUSDT');
    const first = addOverlay([], main, market('ethusdt'), { id: 'ov_custom' });
    expect(first.outcome).toEqual({ kind: 'added', id: 'ov_custom' });
    const withTitle = addOverlay(first.overlays, main, marketRef('dex_screener', 'eth:0xabc'), {
      title: 'PEPE/WETH',
      nextId: () => 'ov_next',
    });
    expect(withTitle.outcome).toEqual({ kind: 'added', id: 'ov_next' });
    expect(overlayName(withTitle.overlays[0] as CompareOverlay)).toBe('ETHUSDT');
    expect(overlayName(withTitle.overlays[1] as CompareOverlay)).toBe('PEPE/WETH');
    expect(overlayMarkets(withTitle.overlays)).toEqual([
      { source: 'binance', symbol: 'ethusdt' },
      { source: 'dex_screener', symbol: 'eth:0xabc' },
    ]);

    const feed = emptyOverlayFeed({ kind: 'blocked', reason: 'Same market as the chart' });
    expect(feed).toEqual({
      candles: [],
      revision: 0,
      status: { kind: 'blocked', reason: 'Same market as the chart' },
    });
  });
});
