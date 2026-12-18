import type { OverlayLegendEntry } from '@md/chart/api';
import { describe, expect, it } from 'vitest';
import { keepSameLegend, sameLegend } from './legend.ts';

const ETH: OverlayLegendEntry = {
  id: 'o1' as OverlayLegendEntry['id'],
  state: 'drawn',
  lastPrice: 2_000,
};
const SOL: OverlayLegendEntry = {
  id: 'o2' as OverlayLegendEntry['id'],
  state: 'waiting',
  lastPrice: null,
};

describe('sameLegend', () => {
  it('holds two empty readings the same', () => {
    expect(sameLegend([], [])).toBe(true);
  });

  it('holds new rows with the same fields the same', () => {
    expect(sameLegend([ETH, SOL], [{ ...ETH }, { ...SOL }])).toBe(true);
  });

  it('tells a row more or less apart', () => {
    expect(sameLegend([ETH], [ETH, SOL])).toBe(false);
    expect(sameLegend([ETH, SOL], [ETH])).toBe(false);
  });

  it('tells apart another order, id, state or last price', () => {
    expect(sameLegend([ETH, SOL], [SOL, ETH])).toBe(false);
    expect(sameLegend([ETH], [{ ...ETH, id: SOL.id }])).toBe(false);
    expect(sameLegend([ETH], [{ ...ETH, state: 'no_overlap' }])).toBe(false);
    expect(sameLegend([ETH], [{ ...ETH, lastPrice: 2_001 }])).toBe(false);
    expect(sameLegend([ETH], [{ ...ETH, lastPrice: null }])).toBe(false);
    expect(sameLegend([SOL], [{ ...SOL, lastPrice: 0 }])).toBe(false);
  });
});

describe('keepSameLegend', () => {
  it('keeps the held list while its rows are the same, so nothing renders again', () => {
    const held = [ETH, SOL];
    expect(keepSameLegend([{ ...ETH }, { ...SOL }])(held)).toBe(held);
  });

  it('takes the new list when a row changed', () => {
    const next = [{ ...ETH, lastPrice: 2_010 }, SOL];
    expect(keepSameLegend(next)([ETH, SOL])).toBe(next);
  });
});
