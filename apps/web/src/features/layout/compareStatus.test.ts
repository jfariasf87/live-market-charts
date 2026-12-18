// `compareNote`: what the strip and the Compare menu say of a compared market, from how the chart
// draws it and how its feed is (the Astra review's seventh finding).
import type { OverlayLegendEntry, OverlayLineState } from '@md/chart/api';
import { describe, expect, it } from 'vitest';
import { en } from '../../i18n/index.ts';
import type { FeedNotice, FeedState } from '../chart/feed.ts';
import { type CompareStatus, compareNote } from './compareStatus.ts';

function entry(state: OverlayLineState, lastPrice: number | null = 34): OverlayLegendEntry {
  return { id: 'o1', state, lastPrice };
}

function status(state: OverlayLineState, feed: Partial<FeedState> | null): CompareStatus {
  return {
    entry: entry(state),
    feed: feed === null ? null : { phase: 'ready', problem: null, notices: [], ...feed },
    retry: () => {},
  };
}

const live: FeedNotice = { kind: 'live', message: 'Not available in this region.' };
const gap: FeedNotice = { kind: 'gap', message: 'The server can’t be reached.' };
const older: FeedNotice = { kind: 'older', message: 'Too many requests.' };

describe('compareNote', () => {
  it('says nothing of a drawn, live market, nor of one hidden, and nothing without a status', () => {
    expect(compareNote(status('drawn', {}), en)).toBeNull();
    expect(compareNote(status('hidden', null), en)).toBeNull();
    expect(compareNote(undefined, en)).toBeNull();
  });

  it('says why the chart does not draw it before anything about its data', () => {
    const failed = { phase: 'failed', notices: [live] } as const;
    expect(compareNote(status('blocked', failed), en)?.text).toBe('Same market as the chart');
    expect(compareNote(status('unsupported', failed), en)?.text).toBe(
      'Not shown on price-based chart types',
    );
  });

  it('tells a history that failed from one still loading, with its reason and a retry of it', () => {
    const problem = { title: 'The server can’t be reached', message: 'Check the connection.' };
    expect(compareNote(status('waiting', { phase: 'failed', problem }), en)).toEqual({
      text: 'Didn’t load',
      detail: 'Check the connection.',
      retry: 'history',
      stale: false,
    });
    expect(compareNote(status('waiting', { phase: 'failed' }), en)?.detail).toBeNull();
    expect(compareNote(status('waiting', { phase: 'loading' }), en)).toEqual({
      text: 'Loading…',
      detail: null,
      retry: null,
      stale: false,
    });
    expect(compareNote(status('waiting', null), en)?.text).toBe('Loading…');
  });

  it('tells a market with no history from one loading, with nothing to retry', () => {
    expect(compareNote(status('waiting', { phase: 'empty' }), en)).toEqual({
      text: 'No history',
      detail: null,
      retry: null,
      stale: false,
    });
  });

  it('says a price that stopped being live is stale, and retries the subscription', () => {
    expect(compareNote(status('drawn', { notices: [live] }), en)).toEqual({
      text: 'Not live',
      detail: 'Not available in this region.',
      retry: 'live',
      stale: true,
    });
  });

  it('says missed bars and older bars that did not load, each with its own retry', () => {
    expect(compareNote(status('drawn', { notices: [gap] }), en)).toEqual({
      text: 'Bars missing',
      detail: 'The server can’t be reached.',
      retry: 'gap',
      stale: false,
    });
    expect(compareNote(status('drawn', { notices: [older] }), en)).toEqual({
      text: 'Older bars didn’t load',
      detail: 'Too many requests.',
      retry: 'older',
      stale: false,
    });
  });

  it('puts a stopped subscription first, then missed bars, whatever order they came in', () => {
    expect(compareNote(status('drawn', { notices: [older, gap, live] }), en)?.retry).toBe('live');
    expect(compareNote(status('drawn', { notices: [older, gap] }), en)?.retry).toBe('gap');
  });

  it('puts what went wrong with its data before what keeps it off the bars in view', () => {
    expect(compareNote(status('no_overlap', { notices: [gap] }), en)?.text).toBe('Bars missing');
    expect(compareNote(status('no_overlap', {}), en)?.text).toBe('No data in view');
    expect(compareNote(status('no_baseline', {}), en)?.text).toBe('No baseline in view');
  });
});
